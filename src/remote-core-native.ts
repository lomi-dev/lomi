/**
 * Desktop face of the shared Remote core (plan-1.0 P2.19). The core runs in Rust
 * (`src-tauri/src/remote_core`): session exchange, relay link, encrypted directory and
 * token renewal. This module only mirrors its state for the shared Remote Web panel, so
 * the Host list has one source of truth. The shape matches the web `CoreClient`.
 */
import type {
  DirectoryChat,
  DirectoryTerminal,
} from "../../remote-web/src/core/host";
import type { DesktopTunnelPort, TunnelEvent } from "./remote-client";
import type { RemoteLogo } from "./remote-logo";

export interface NativeHost {
  id: string;
  name: string | null;
  online: boolean;
  accessEpoch: string;
  runtimeGeneration: string;
  /** The server reports another Host key than the pinned one. */
  pinMismatch?: boolean;
  pinFingerprint?: string | null;
  pendingFingerprint?: string | null;
  workspaces: Array<{
    id: string;
    name: string | null;
    /** Absent until the Host reports one. */
    logo?: RemoteLogo | null;
    epoch: string;
    chats?: DirectoryChat[];
    terminals?: DirectoryTerminal[];
  }>;
}
export interface NativeCoreState {
  status:
    | "idle"
    | "cached"
    | "session"
    | "link-ready"
    | "link-down"
    | "update-required"
    | "signed-out";
  hosts: NativeHost[];
  fromMemory: boolean;
  refreshing: boolean;
  fresh: boolean;
  degraded: boolean;
  accountId?: string;
}
export type NativeCoreEvent =
  | { type: "state"; state: NativeCoreState }
  | { type: "mark"; name: string; detail?: Record<string, number> };

export interface NativeCoreDeps {
  /** The device tunnel (src/remote-client.ts); absent in tests. */
  tunnel?: DesktopTunnelPort;
  /** Resolves false when the build does not configure the core. */
  start(
    onEvent: (event: NativeCoreEvent) => void,
    expectedAccount?: string,
  ): Promise<boolean>;
  names(hosts: unknown[]): Promise<void>;
  renew(): Promise<void>;
  wipe(): Promise<void>;
  mark(name: string, detail?: Record<string, number>): void;
}

// Fail closed until Rust speaks: the old inventory reads stay on.
const INITIAL: NativeCoreState = {
  status: "idle",
  hosts: [],
  fromMemory: false,
  refreshing: false,
  fresh: false,
  degraded: true,
};

/** What the Host list shows: names from the Host's directory, an id prefix until they are known. */
export const hostLabel = (h: Pick<NativeHost, "id" | "name">) =>
  h.name ?? "Computer " + h.id.slice(0, 8);
export const workspaceLabel = (w: { id: string; name: string | null }) =>
  w.name ?? "Workspace " + w.id.slice(0, 8);

/** Same key as the web client: what the connect flow depends on (not names). */
export const availabilityKey = (hosts: NativeHost[]) =>
  JSON.stringify(
    hosts.map((h) => [
      h.id,
      h.online,
      h.accessEpoch,
      h.runtimeGeneration,
      h.workspaces.map((w) => [w.id, w.epoch]),
    ]),
  );

export class NativeCoreClient {
  private state: NativeCoreState = INITIAL;
  /** The state as Rust sent it; `state` adds the names the tunnel's directory reported since. */
  private raw: NativeCoreState = INITIAL;
  private readonly names = new Map<
    string,
    { name?: string; workspaces: Map<string, string> }
  >();
  private readonly listeners = new Set<() => void>();
  private readonly availability = new Set<() => void>();
  private startedFor: string | undefined | null = null;

  private readonly deps: NativeCoreDeps;

  constructor(deps: NativeCoreDeps) {
    this.deps = deps;
  }

  getState = (): NativeCoreState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  onAvailabilityChange(listener: () => void): () => void {
    this.availability.add(listener);
    return () => this.availability.delete(listener);
  }

  /** Account known: start (or re-ask for) the session exchange; Rust guards the account. */
  async connect(accountId?: string, _linkUrl?: string): Promise<void> {
    if (this.startedFor === accountId)
      return void this.deps.renew().catch(() => {});
    this.startedFor = accountId;
    try {
      const enabled = await this.deps.start((e) => this.onEvent(e), accountId);
      if (!enabled) this.set({ ...INITIAL });
    } catch {
      this.set({ ...INITIAL });
    }
  }

  start(): Promise<void> {
    return Promise.resolve();
  }
  renew(): Promise<void> {
    return this.deps.renew();
  }
  noteNames(hosts: unknown[]): void {
    // Show the directory's names at once; Rust persists them and reports them back later.
    for (const h of hosts as Array<{
      hostId?: string;
      name?: string | null;
      workspaces?: Array<{ workspaceId?: string; name?: string | null }>;
    }>) {
      if (!h?.hostId) continue;
      const known: { name?: string; workspaces: Map<string, string> } =
        this.names.get(h.hostId) ?? { workspaces: new Map() };
      if (h.name) known.name = h.name;
      for (const w of h.workspaces ?? [])
        if (w.workspaceId && w.name)
          known.workspaces.set(w.workspaceId, w.name);
      this.names.set(h.hostId, known);
    }
    this.set(this.raw);
    void this.deps.names(hosts).catch(() => {});
  }
  async wipe(): Promise<void> {
    await this.deps.wipe();
    this.names.clear();
    this.startedFor = null;
  }
  stop(): void {}

  // The port Remote Web's `HostTunnel` takes (core/tunnel.ts `tunnelFor`): the tunnel runs in Rust.
  tunnelRequest = <T>(op: string, data?: unknown): Promise<T> =>
    this.deps.tunnel
      ? this.deps.tunnel.request<T>(op, data)
      : Promise.reject(new Error("TUNNEL_UNAVAILABLE"));
  onTunnelEvent = (
    listener: (tunnel: number, event: TunnelEvent) => void,
  ): (() => void) => this.deps.tunnel?.onTunnelEvent(listener) ?? (() => {});
  ensureDevice = (): Promise<unknown> =>
    this.deps.tunnel?.ensureDevice() ?? Promise.resolve();
  acceptHostKey(hostId: string, fingerprint: string): Promise<boolean> {
    return this.tunnelRequest<boolean>("acceptHostKey", {
      hostId,
      fingerprint,
    });
  }

  private set(next: NativeCoreState) {
    this.raw = next;
    this.state = this.names.size
      ? {
          ...next,
          hosts: next.hosts.map((h) => {
            const known = this.names.get(h.id);
            return !known
              ? h
              : {
                  ...h,
                  name: h.name ?? known.name ?? null,
                  workspaces: h.workspaces.map((w) => ({
                    ...w,
                    name: w.name ?? known.workspaces.get(w.id) ?? null,
                  })),
                };
          }),
        }
      : next;
    for (const listener of [...this.listeners]) listener();
  }

  private onEvent(event: NativeCoreEvent) {
    if (event.type === "mark") return this.deps.mark(event.name, event.detail);
    const before = this.raw;
    this.set(event.state);
    // Cache snapshots never trigger a connect re-read; session and link changes do.
    if (
      !event.state.fromMemory &&
      availabilityKey(before.hosts) !== availabilityKey(event.state.hosts)
    )
      for (const listener of [...this.availability]) listener();
  }
}
