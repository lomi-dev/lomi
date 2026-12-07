import type { Terminal } from "@xterm/xterm";
import { t } from "./i18n";
import { GridPainter } from "./remote-terminal-paint";
import { TerminalGridModel } from "../../remote-web/src/terminal-grid-model";
import {
  TunnelTerminalChannel,
  type HostTunnel,
} from "../../remote-web/src/core/tunnel";
import type { TerminalMessage } from "../../remote-web/src/core/terminal-message";
import { refusalNotice } from "./remote-terminal-refusal";

/** A Host pane shown by a desktop terminal runtime (the tunnel replaces the local PTY). */
export interface RemoteTerminalBinding {
  tunnel: HostTunnel;
  workspaceId: string;
  paneId: string;
  /** The Host's pane state (`running`, `starting`, `exited`, ...). */
  state: string;
  session: { sessionId: string; sessionEpoch: string } | null;
}

/** What the session reports back to its `TerminalRuntime`. */
export interface RemoteTerminalView {
  readonly terminal: Terminal;
  status(
    status: "starting" | "running" | "exited" | "error",
    error?: string,
  ): void;
  report(message: string): void;
  /** The Host grid's size: this view's own, or another device's that the pane scales (true). */
  adoptSize(size: { cols: number; rows: number }): boolean;
  /** This device sizes the terminal: its pane's size is sent through `resize`. */
  takeSize(): void;
}

/** Input waiting for the Host's acknowledgement of the previous batch. */
const INPUT_LIMIT = 64 * 1024;
const ATTACH_RETRIES = 3;
const STALL_MS = 1000;
const encoder = new TextEncoder();
const errorCode = (error: unknown) =>
  error instanceof Error && /^[A-Z][A-Z0-9_]{0,79}$/.test(error.message)
    ? error.message
    : "TERMINAL_FAILED";

/**
 * One Host terminal on xterm over the device tunnel: a `terminal` stream whose grid messages
 * feed Remote Web's `TerminalGridModel`, painted onto xterm at most once per frame. The
 * control lease follows focus; input is sent in order, one batch in flight, and an
 * unconfirmed batch is reported, never sent again. A closed stream reattaches on the same
 * xterm when the tunnel reopens.
 */
export class RemoteTerminal {
  private channel?: TunnelTerminalChannel;
  private model = new TerminalGridModel();
  private painter = new GridPainter();
  private generation = 0;
  private started = false;
  private disposed = false;
  private reported = "";
  private claimRetries = 0;
  private reset = true;
  private frame = 0;
  /** Since when this view's own size has not reached the Host's grid; past `STALL_MS` it paints anyway. */
  private stalledSince?: number;
  private stallTimer?: ReturnType<typeof setTimeout>;
  private writing = false;
  private dirty = false;
  private focused = false;
  private controlled = false;
  private wantSize = false;
  private claiming = false;
  private exited = false;
  private attempts = 0;
  private handledOpens = 0;
  private input: Uint8Array[] = [];
  private inputBytes = 0;
  private sending = false;
  private readonly unsubscribe: () => void;
  /** The Host refused this device control (View preset): typing is dropped, so say so once. */
  private denied = false;
  private readonly refusal = refusalNotice();
  /** The user typed without control since the last granted claim. */
  private typed = false;

  constructor(
    private binding: RemoteTerminalBinding,
    private readonly view: RemoteTerminalView,
  ) {
    this.unsubscribe = binding.tunnel.subscribe(() => this.tunnelChanged());
    this.setInput();
    this.keys = view.terminal.onKey(() => {
      if (this.controlled) return;
      // Control can end without a refusal (a preset lowered to View): ask, and explain a refusal.
      this.typed = true;
      if (this.denied) this.explainRefusal();
      void this.claim();
    });
  }
  private readonly keys: { dispose(): void };

  start() {
    if (this.started) return;
    this.started = true;
    void this.attach();
  }

  /** A new Host snapshot of the pane: a new session (restart) attaches it. */
  configure(binding: RemoteTerminalBinding) {
    const previous = this.binding.session;
    this.binding = binding;
    if (
      this.started &&
      (previous?.sessionId !== binding.session?.sessionId ||
        previous?.sessionEpoch !== binding.session?.sessionEpoch ||
        (!binding.session && binding.state !== this.lastState))
    )
      void this.attach();
    this.lastState = binding.state;
  }
  private lastState = "";

  /** Restart after an attach error: the same session, a new stream. */
  reconnect() {
    this.attempts = 0;
    void this.attach();
  }

  focus(focused: boolean) {
    if (this.focused === focused) return;
    this.focused = focused;
    if (focused) void this.claim();
    else this.release();
  }

  write(data: string) {
    if (!this.channel || !this.controlled)
      throw new Error(
        t("Terminal input is not active yet; the input was not sent."),
      );
    const bytes = encoder.encode(data);
    if (this.inputBytes + bytes.length > INPUT_LIMIT)
      throw new Error(
        t(
          "Too much input is waiting for the Host; the latest input was not sent.",
        ),
      );
    this.input.push(bytes);
    this.inputBytes += bytes.length;
    void this.pump();
  }

  /** Whether this view may size the terminal now; without control it claims and asks later. */
  requestSize() {
    if (this.controlled) return true;
    this.wantSize = true;
    void this.claim();
    return false;
  }

  /** Sends this view's size; false without control (the Host's size stays). */
  resize(cols: number, rows: number) {
    if (!this.channel || !this.controlled) return false;
    void this.channel.resize(cols, rows).catch(() => {});
    return true;
  }

  /** xterm was fitted to its container: without control the Host's size stays, so its grid is painted again. */
  fitted() {
    this.reset = true;
    this.schedule();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    cancelAnimationFrame(this.frame);
    clearTimeout(this.stallTimer);
    this.unsubscribe();
    this.keys.dispose();
    this.dropInput();
    const channel = this.channel;
    this.channel = undefined;
    // Closing the stream ends the lease; the Host process keeps running.
    void channel?.close();
  }

  private async attach() {
    const generation = ++this.generation;
    const previous = this.channel;
    this.channel = undefined;
    this.controlled = false;
    this.claiming = false;
    this.dropInput();
    this.setInput();
    void previous?.close();
    const { tunnel, workspaceId, paneId, session, state } = this.binding;
    if (!session) {
      this.exited = true;
      this.status(
        state === "starting" || state === "publishing" ? "starting" : "exited",
      );
      return;
    }
    this.exited = false;
    try {
      await tunnel.open();
      if (generation !== this.generation) return;
      this.handledOpens = tunnel.getView().opens;
      const channel = new TunnelTerminalChannel(tunnel, workspaceId, {
        paneId,
        sessionEpoch: session.sessionEpoch,
      });
      this.channel = channel;
      this.model = new TerminalGridModel();
      this.reset = true;
      channel.onClose(() => this.closed(generation));
      channel.onTerminal((message) => this.message(generation, message));
      await channel.attach();
      if (generation !== this.generation) return;
      // OPEN and the claim go out back to back: the Host holds the claim until the snapshot is sent.
      if (this.focused) void this.claim();
    } catch (error) {
      if (generation !== this.generation || this.disposed) return;
      this.channel = undefined;
      // A closed tunnel reattaches when it reopens.
      if (tunnel.isOpen) this.retry(generation, errorCode(error));
    }
  }

  /** A failed or closed stream is opened again a few times with backoff, then reported. */
  private retry(generation: number, code: string) {
    if (++this.attempts <= ATTACH_RETRIES) {
      setTimeout(() => {
        if (generation === this.generation && !this.disposed)
          void this.attach();
      }, 1_000 * this.attempts);
      return;
    }
    this.status(
      "error",
      t(
        "The Host terminal could not be opened ({code}). Restart connects again.",
        { code },
      ),
    );
  }

  private message(generation: number, message: TerminalMessage) {
    if (generation !== this.generation || this.disposed) return;
    let event;
    try {
      event = this.model.apply(message);
    } catch {
      // The stream cannot continue (gap, malformed): a new stream starts with a snapshot.
      void this.attach();
      return;
    }
    if (event.type === "grid") {
      if (message.kind === 1) {
        this.reset = true;
        this.attempts = 0;
      }
      this.schedule();
    } else if (event.type === "exit") {
      this.exited = true;
      this.controlled = false;
      this.setInput();
      this.status("exited");
    } else if (event.type === "control" && !event.controlled) {
      // Another device took control, or the owner just approved this one: claim again while focused.
      if (this.controlled) {
        this.controlled = false;
        this.setInput();
        if (this.focused)
          setTimeout(() => {
            if (generation === this.generation) void this.claim();
          }, 1_000);
      }
    }
  }

  private closed(generation: number) {
    if (generation !== this.generation || this.disposed) return;
    this.channel = undefined;
    this.controlled = false;
    this.claiming = false;
    this.dropInput();
    this.setInput();
    // The Host closes the stream behind an exit; a lost tunnel reattaches on reopen.
    if (this.exited || !this.binding.tunnel.isOpen) return;
    this.retry(generation, "CHANNEL_CLOSED");
  }

  private tunnelChanged() {
    const view = this.binding.tunnel.getView();
    if (
      !this.started ||
      this.disposed ||
      this.exited ||
      view.phase !== "open" ||
      view.opens <= this.handledOpens ||
      this.channel
    )
      return;
    this.handledOpens = view.opens;
    this.attempts = 0;
    void this.attach();
  }

  private status(
    status: "starting" | "running" | "exited" | "error",
    error?: string,
  ) {
    const key = `${status}:${error ?? ""}`;
    if (key === this.reported) return;
    this.reported = key;
    this.view.status(status, error);
  }

  private schedule() {
    this.dirty = true;
    if (!this.frame && !this.writing)
      this.frame = requestAnimationFrame(() => this.paint());
  }

  /** One paint per frame and one write in xterm's queue: output never piles up behind the parser. */
  private paint() {
    this.frame = 0;
    if (this.disposed) return;
    const grid = this.model.snapshot();
    if (grid.cols < 1 || grid.rows < 1) return;
    const terminal = this.view.terminal;
    // The grid keeps the size its sizing device gave it; this pane scales it to fit.
    const scaled = this.view.adoptSize({ cols: grid.cols, rows: grid.rows });
    if (terminal.cols !== grid.cols || terminal.rows !== grid.rows) {
      // This view's own size is on its way to the Host: keep the last frame rather than
      // squeezing xterm back to the old grid every frame (that flickers). `fitted` paints again.
      // If the size never arrives (the resize was refused), paint the Host's grid after a moment
      // instead of freezing on the last frame.
      const now = performance.now();
      this.stalledSince ??= now;
      if (!scaled && now - this.stalledSince < STALL_MS) {
        this.dirty = true;
        clearTimeout(this.stallTimer);
        this.stallTimer = setTimeout(() => this.schedule(), STALL_MS);
        return;
      }
      terminal.resize(Math.max(2, grid.cols), Math.max(1, grid.rows));
      this.reset = true;
    }
    this.stalledSince = undefined;
    if (this.reset) {
      terminal.reset();
      this.painter = new GridPainter();
      this.reset = false;
    }
    this.dirty = false;
    this.writing = true;
    terminal.write(this.painter.paint(grid), () => {
      this.writing = false;
      if (!this.exited) this.status("running");
      if (this.dirty) this.schedule();
    });
  }

  private async claim() {
    const channel = this.channel;
    if (!channel || this.claiming || this.controlled || this.exited) return;
    this.claiming = true;
    try {
      const result = await channel.claim();
      if (channel !== this.channel) return;
      this.denied = result.type !== "result";
      if (this.denied && this.typed) this.explainRefusal();
      if (result.type !== "result") {
        // The Host may need a moment after the owner's approval: ask again a few times.
        if (this.focused && ++this.claimRetries <= 3)
          setTimeout(() => {
            if (channel === this.channel) void this.claim();
          }, 1_000 * this.claimRetries);
        return;
      }
      this.claimRetries = 0;
      this.typed = false;
      if (!this.focused) {
        await channel.release().catch(() => {});
        return;
      }
      this.controlled = true;
      this.setInput();
      // Only a user act moves the size here; a claim made again after another device took
      // control must not take the size back, or the two devices ping-pong.
      if (this.wantSize) {
        this.wantSize = false;
        this.view.takeSize();
      }
    } catch {
      // A refused or lost claim leaves the pane read-only; focus claims again.
    } finally {
      if (channel === this.channel) this.claiming = false;
    }
  }

  private release() {
    const channel = this.channel;
    if (!channel || !this.controlled) return;
    this.controlled = false;
    this.setInput();
    this.dropInput();
    void channel.release().catch(() => {});
  }

  private async pump() {
    const channel = this.channel;
    if (this.sending || !channel) return;
    this.sending = true;
    try {
      while (this.input.length && channel === this.channel) {
        const parts = this.input.splice(0);
        this.inputBytes = 0;
        const batch = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const part of parts) {
          batch.set(part, at);
          at += part.length;
        }
        let reply: unknown;
        try {
          reply = await channel.input(batch);
        } finally {
          batch.fill(0);
        }
        // A preset lowered to View refuses input without ending control: stop typing and say so.
        if (reply && typeof reply === "object" && "refused" in reply) {
          if (channel !== this.channel) return;
          this.dropInput();
          this.controlled = false;
          this.denied = true;
          this.setInput();
          this.explainRefusal();
          return;
        }
      }
    } catch {
      if (channel === this.channel && !this.disposed) {
        this.dropInput();
        this.controlled = false;
        this.setInput();
        this.view.report(
          t(
            "Terminal input could not be confirmed by the Host and was not sent again.",
          ),
        );
        if (this.focused) void this.claim();
      }
    } finally {
      this.sending = false;
    }
  }

  private dropInput() {
    for (const part of this.input) part.fill(0);
    this.input = [];
    this.inputBytes = 0;
  }

  private explainRefusal() {
    if (this.refusal(true)) this.view.report(t("Control unavailable"));
  }

  private setInput() {
    this.view.terminal.options.disableStdin = !this.controlled;
  }
}
