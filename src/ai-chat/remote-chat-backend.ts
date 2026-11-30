import type { Channel } from "@tauri-apps/api/core";
import { validateShape } from "@lomi/remote-contracts";
import {
  TunnelWorkspaceChannel,
  type HostTunnel,
} from "../../../remote-web/src/core/tunnel";
import {
  checkAttachment,
  commandErrorText,
  uploadErrorText,
} from "../../../remote-web/src/chat-model";
import { t } from "../i18n";
import {
  localChat,
  type ChatBackend,
  type ChatChangedPayload,
  type ChatFeature,
} from "./chat-backend";
import {
  ChatFollower,
  hostCliModels,
  hostCliStatus,
  hostMessage,
  hostSettings,
  hostThread,
  type HostFrame,
  type HostMessage,
  type HostProvider,
  type HostThread,
} from "./remote-chat-model";
import type {
  Attachment,
  ChatSettings,
  ThreadLive,
  ThreadMessage,
  ThreadStreamEvent,
} from "./types";

type Json = Record<string, any>;
type Sink = (event: ThreadStreamEvent) => void;

/** Controls the Host chat API lacks; see `supports`. */
const UNSUPPORTED = new Set<ChatFeature>([
  "rewind",
  "steer",
  "commands",
  "mentions",
  "fileDrop",
  "moveThread",
  "usage",
  "providerSettings",
]);
const PAGE = 50;
const SEND_TIMEOUT_MS = 30_000;
const STREAM_LINGER_MS = 30_000;
const ATTACH_WAIT_MS = 1500;

class HostChatError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
    readonly effect: string | undefined,
  ) {
    super(message);
  }
}

const unknownOutcome = () =>
  t(
    "The Host did not confirm the result. Refresh to see the current state before trying again.",
  );

/** One thread's Host chat stream, shared by the views, sends and attaches of the thread. */
class ThreadStream {
  refs = 0;
  channel?: TunnelWorkspaceChannel;
  ready: Promise<void> = Promise.resolve();
  readonly sinks = new Set<Sink>();
  readonly follower: ChatFollower;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly owner: RemoteChatBackend,
    readonly threadId: string,
  ) {
    this.follower = new ChatFollower({
      event: (event) => this.dispatch(event),
      message: (message) => owner.finished(this, message),
      thread: (thread) => owner.threadChanged(thread),
      changed: () => owner.emitChanged(threadId),
      resubscribe: () => void this.subscribe(),
    });
  }

  dispatch(event: ThreadStreamEvent) {
    for (const sink of this.sinks) sink(event);
  }

  acquire() {
    this.refs++;
    clearTimeout(this.timer);
    if (!this.channel) this.open();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.refs > 0) return;
      // A remount or a send right before the view subscribes keeps the stream.
      this.timer = setTimeout(() => this.close(), STREAM_LINGER_MS);
    };
  }

  open() {
    const tunnel = this.owner.tunnel;
    if (!tunnel) return;
    const channel = new TunnelWorkspaceChannel(tunnel, this.owner.workspaceId);
    this.channel = channel;
    channel.subscribe((message) => {
      if (message.kind !== 6 || this.channel !== channel) return;
      let frame: unknown;
      try {
        frame = JSON.parse(new TextDecoder().decode(message.bytes));
      } catch {
        frame = undefined;
      }
      this.follower.handle(
        validateShape("chat-stream-frame", frame)
          ? (frame as HostFrame)
          : { type: "resync", reason: "snapshot_invalid" },
      );
    });
    channel.onClose(() => {
      if (this.channel === channel) this.channel = undefined;
    });
    this.ready = this.subscribe();
  }

  subscribe() {
    const channel = this.channel;
    if (!channel) return Promise.resolve();
    return channel
      .call({
        method: "chat.subscribe",
        params: { threadId: this.threadId, after: this.follower.cursor() },
      } as never)
      .then(
        () => {},
        () => this.owner.emitChanged(this.threadId),
      );
  }

  /** Reopens on a new tunnel while something still uses the stream. */
  reconnect() {
    const old = this.channel;
    this.channel = undefined;
    void old?.close();
    if (this.refs > 0) this.open();
  }

  close() {
    clearTimeout(this.timer);
    const channel = this.channel;
    this.channel = undefined;
    void channel?.close();
    this.owner.streams.delete(this.threadId);
  }

  /** The running reply, waiting briefly for the subscription's snapshot. */
  async live() {
    await this.ready;
    for (
      let waited = 0;
      !this.follower.live && waited < ATTACH_WAIT_MS;
      waited += 50
    )
      await new Promise((resolve) => setTimeout(resolve, 50));
    return this.follower.live;
  }
}

interface LocalFile {
  attachment: Attachment;
  file: Blob;
  url?: string;
}

/**
 * The thread pane's `ai_*` calls answered by the Host chat service (`chat.*`) over the
 * device tunnel. Threads live and run on the Host; mutations are sent once with an
 * operation id and an unconfirmed outcome is reported, never replayed. Files are kept
 * in memory and uploaded with the message that sends them.
 */
export class RemoteChatBackend implements ChatBackend {
  readonly key: string;
  tunnel?: HostTunnel;
  grants: ReadonlySet<string> = new Set();
  /** Shown as the thread folder (the remote workspace root). */
  root = "";
  readonly streams = new Map<string, ThreadStream>();
  private channel?: TunnelWorkspaceChannel;
  private readonly threads = new Map<string, HostThread>();
  private providers?: Promise<HostProvider[]>;
  private readonly listeners = new Set<(payload: ChatChangedPayload) => void>();
  private readonly files = new Map<string, LocalFile>();
  /** Image URLs of files sent from this device, by Host attachment id. */
  private readonly sent = new Map<string, string>();

  constructor(
    hostId: string,
    readonly workspaceId: string,
  ) {
    this.key = `remote:${hostId}:${workspaceId}`;
  }

  /** Binds a (new) tunnel: open thread streams resume on it. */
  connect(tunnel: HostTunnel) {
    void this.channel?.close();
    this.channel = undefined;
    this.tunnel = tunnel;
    this.providers = undefined;
    for (const stream of this.streams.values()) stream.reconnect();
  }

  disconnect(tunnel: HostTunnel) {
    if (this.tunnel !== tunnel) return;
    this.tunnel = undefined;
    void this.channel?.close();
    this.channel = undefined;
    for (const stream of this.streams.values()) stream.reconnect();
  }

  supports(feature: ChatFeature) {
    if (feature.startsWith("permission:")) {
      const mode = feature.slice("permission:".length);
      return (
        mode === "read-only" || this.grants.has(`chat.permissions.${mode}`)
      );
    }
    return !UNSUPPORTED.has(feature);
  }

  onChanged(listener: (payload: ChatChangedPayload) => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  emitChanged(threadId: string | null) {
    for (const listener of [...this.listeners])
      listener({ scope: "threads", threadId });
  }

  watch(threadId: string) {
    return this.stream(threadId).acquire();
  }

  private stream(threadId: string) {
    let stream = this.streams.get(threadId);
    if (!stream) {
      stream = new ThreadStream(this, threadId);
      this.streams.set(threadId, stream);
    }
    return stream;
  }

  threadChanged(thread: HostThread) {
    this.threads.set(thread.threadId, thread);
    this.emitChanged(thread.threadId);
  }

  /** A stored message from the stream: a settled reply ends the turn of its sinks. */
  finished(stream: ThreadStream, message: ThreadMessage) {
    const thread = this.threads.get(stream.threadId);
    const settled =
      message.role === "assistant" &&
      message.state !== "dispatching" &&
      message.state !== "streaming";
    if (thread && settled)
      stream.dispatch({
        type: "final",
        thread: { ...this.summary(thread), streaming: false },
        message,
      });
    else this.emitChanged(stream.threadId);
    if (settled) stream.sinks.clear();
  }

  private summary(thread: HostThread) {
    this.threads.set(thread.threadId, thread);
    return hostThread(thread, this.root);
  }

  invoke<T>(command: string, args: Json = {}): Promise<T> {
    const handler = (this.commands as Record<string, (args: Json) => unknown>)[
      command
    ];
    if (!handler)
      return Promise.reject(
        new Error(t("This action is not available for remote workspaces.")),
      );
    try {
      return Promise.resolve(handler(args)) as Promise<T>;
    } catch (cause) {
      return Promise.reject(cause);
    }
  }

  private readonly commands = {
    ai_chat_settings: async (): Promise<ChatSettings> => {
      const [providers, local] = await Promise.all([
        this.providerList(),
        localChat
          .invoke<ChatSettings>("ai_chat_settings")
          .catch(() => undefined),
      ]);
      return hostSettings(providers, local);
    },
    ai_cli_status: async ({ cli }: Json) =>
      hostCliStatus(await this.providerList(), cli),
    ai_cli_models: async ({ cli }: Json) =>
      hostCliModels(await this.providerList(), cli),
    ai_threads_list: async () => {
      const result = await this.rpc("chat.threads.list", {
        cursor: null,
        limit: 200,
      });
      return (result.threads as HostThread[])
        .map((thread) => this.summary(thread))
        .sort((a, b) => b.updatedMs - a.updatedMs);
    },
    ai_thread_snapshot: async ({ threadId }: Json) => {
      const result = await this.page(threadId, null);
      return {
        thread: this.summary(result.thread),
        messages: (result.messages as HostMessage[]).map(hostMessage),
        hasMore: result.hasMore,
      };
    },
    ai_thread_messages_before: async ({ threadId, beforeSeq }: Json) => {
      const result = await this.page(threadId, String(beforeSeq));
      return {
        messages: (result.messages as HostMessage[]).map(hostMessage),
        hasMore: result.hasMore,
      };
    },
    ai_thread_create: async ({ request }: Json) => {
      const result = await this.mutate("chat.thread.create", {
        operationId: request.operationId,
        providerId: request.instanceId,
        model: request.model,
        effort: request.effort ?? null,
        // A Host thread starts read-only; the composer raises it with the device's grants.
        permissions: "read-only",
        workspaceMode: "project",
        title: request.title || null,
      });
      return this.summary(result.thread);
    },
    ai_thread_update: async ({ request }: Json) => {
      const known = this.threads.get(request.threadId);
      if (request.instanceId && request.instanceId !== known?.providerId)
        throw new Error(
          t("This action is not available for remote workspaces."),
        );
      const base = {
        operationId: crypto.randomUUID(),
        threadId: request.threadId,
        expectedRevision: String(request.expectedRevision),
      };
      const result = request.permissions
        ? await this.mutate("chat.thread.setPermissions", {
            ...base,
            permissions: request.permissions,
          })
        : await this.mutate("chat.thread.update", {
            ...base,
            title: request.title ?? null,
            model: request.model ?? null,
            ...("effort" in request && { effort: request.effort }),
          });
      const summary = this.summary(result.thread);
      this.emitChanged(summary.threadId);
      return summary;
    },
    ai_thread_delete: async ({ request }: Json) => {
      await this.mutate("chat.thread.delete", {
        operationId: crypto.randomUUID(),
        threadId: request.threadId,
        expectedRevision: String(request.expectedRevision),
      });
      this.threads.delete(request.threadId);
      this.emitChanged(request.threadId);
    },
    ai_thread_send: ({ request, onEvent }: Json) => this.send(request, onEvent),
    ai_thread_attach: ({ threadId, onEvent }: Json) =>
      this.attach(threadId, onEvent),
    ai_thread_stop: async ({ threadId }: Json) => {
      await this.rpc("chat.stop", { threadId });
    },
    ai_attachment_pick: () => this.pick(),
    ai_attachment_import_bytes: ({ name, data }: Json) => {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      const extension = String(name).split(".").pop()?.toLowerCase();
      const type = `image/${extension === "jpg" ? "jpeg" : extension}`;
      return this.keep(new File([bytes], name, { type }));
    },
    ai_attachment_preview: ({ id }: Json) => {
      const url = this.files.get(id)?.url ?? this.sent.get(id);
      if (!url) throw new Error("no preview");
      return url;
    },
    ai_attachment_discard: ({ id }: Json) => {
      const file = this.files.get(id);
      if (file?.url) URL.revokeObjectURL(file.url);
      this.files.delete(id);
    },
    ai_attachment_copy: () => {
      throw new Error(t("Attach the files again to send them to the Host."));
    },
  };

  private providerList() {
    this.providers ??= this.rpc("chat.providers", {}).then(
      (result) => result.providers as HostProvider[],
    );
    this.providers.catch(() => (this.providers = undefined));
    return this.providers;
  }

  private async page(threadId: string, beforeSeq: string | null) {
    try {
      return await this.rpc("chat.thread.get", {
        threadId,
        beforeSeq,
        limit: PAGE,
      });
    } catch (cause) {
      // The thread pane reads this as a deleted thread.
      if (cause instanceof HostChatError && cause.code === "RESOURCE_NOT_FOUND")
        throw new Error("thread not found");
      throw cause;
    }
  }

  private async send(request: Json, onEvent: Channel<ThreadStreamEvent>) {
    const threadId: string = request.threadId;
    const stream = this.stream(threadId);
    const release = stream.acquire();
    const sink: Sink = (event) => onEvent.onmessage(event);
    try {
      await stream.ready;
      let revision = String(request.expectedRevision);
      // The Host sends with the thread's model: a model picked in the composer is set first.
      const known = this.threads.get(threadId);
      if (known && request.model && request.model !== known.model) {
        const updated = await this.mutate("chat.thread.update", {
          operationId: crypto.randomUUID(),
          threadId,
          expectedRevision: revision,
          model: request.model,
        });
        this.threads.set(threadId, updated.thread);
        revision = updated.thread.revision;
      }
      const attachments: string[] = [];
      for (const id of request.attachments as string[])
        attachments.push(await this.upload(threadId, id));
      stream.sinks.add(sink);
      let result: Json;
      try {
        result = await this.mutate(
          "chat.send",
          {
            operationId: request.operationId,
            threadId,
            expectedRevision: revision,
            text: request.text,
            attachments,
          },
          SEND_TIMEOUT_MS,
        );
      } catch (cause) {
        stream.sinks.delete(sink);
        throw cause;
      }
      for (const id of request.attachments as string[]) this.files.delete(id);
      return {
        thread: this.summary(result.thread),
        user: hostMessage(result.user),
        assistant: hostMessage(result.assistant),
      };
    } finally {
      release();
    }
  }

  private async attach(
    threadId: string,
    onEvent: Channel<ThreadStreamEvent>,
  ): Promise<ThreadLive | null> {
    const stream = this.stream(threadId);
    const release = stream.acquire();
    try {
      const live = await stream.live();
      if (!live) return null;
      stream.sinks.add((event) => onEvent.onmessage(event));
      return {
        messageId: live.messageId,
        seq: live.seq,
        content: live.text,
        activity: [],
      };
    } finally {
      release();
    }
  }

  /** Uploads a kept file to the thread; resolves with its Host attachment id. */
  private async upload(threadId: string, id: string) {
    const local = this.files.get(id);
    const channel = this.rpcChannel();
    if (!local)
      throw new Error(t("Attach the files again to send them to the Host."));
    try {
      const attachment = await channel.upload(
        threadId,
        local.attachment.name,
        local.file,
        () => {},
        new AbortController().signal,
      );
      if (local.url) this.sent.set(attachment.attachmentId, local.url);
      return attachment.attachmentId as string;
    } catch (cause) {
      throw new Error(
        uploadErrorText(cause instanceof Error ? cause.message : ""),
      );
    }
  }

  private keep(file: File): Attachment {
    const refusal = checkAttachment(file, []);
    if (refusal) throw new Error(refusal);
    const attachment: Attachment = {
      id: `remote-${crypto.randomUUID()}`,
      name: file.name,
      mime: file.type || "text/plain",
      kind: file.type.startsWith("image/")
        ? "image"
        : file.type === "application/pdf"
          ? "pdf"
          : "text",
      size: file.size,
    };
    this.files.set(attachment.id, {
      attachment,
      file,
      url: attachment.kind === "image" ? URL.createObjectURL(file) : undefined,
    });
    return attachment;
  }

  /** The webview's file chooser: Host files never touch the local chat store. */
  private pick() {
    return new Promise<Attachment[]>((resolve, reject) => {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept =
        "image/png,image/jpeg,image/gif,image/webp,application/pdf,text/*,.md,.json,.csv,.log,.yaml,.yml,.toml";
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.removeEventListener("focus", onFocus);
        try {
          resolve([...(input.files ?? [])].map((file) => this.keep(file)));
        } catch (cause) {
          reject(cause);
        }
      };
      // WebKit may not fire `cancel`: a returning focus without files ends the pick.
      const onFocus = () => setTimeout(finish, 500);
      input.addEventListener("change", finish);
      input.addEventListener("cancel", finish);
      window.addEventListener("focus", onFocus);
      input.click();
    });
  }

  private rpcChannel() {
    if (!this.tunnel) throw new Error(t("The Host connection closed."));
    if (!this.channel || this.channel.isClosed)
      this.channel = new TunnelWorkspaceChannel(this.tunnel, this.workspaceId);
    return this.channel;
  }

  private async rpc(method: string, params: Json, timeoutMs?: number) {
    const raw = (await this.rpcChannel().call(
      { method, params } as never,
      timeoutMs,
    )) as Json;
    if (raw?.type === "error")
      throw new HostChatError(
        commandErrorText(
          raw.error?.code,
          raw.error?.message || raw.error?.code,
        ),
        raw.error?.code,
        raw.error?.effect,
      );
    if (raw?.type !== "result" || raw.result?.method !== method)
      throw new Error(t("The Host returned an unexpected response."));
    return raw.result.params as Json;
  }

  /** Sends one change; an outcome the Host did not confirm is reported, never replayed. */
  private async mutate(method: string, params: Json, timeoutMs?: number) {
    // Without a connection nothing was sent: that failure is definite.
    this.rpcChannel();
    try {
      return await this.rpc(method, params, timeoutMs);
    } catch (cause) {
      if (cause instanceof HostChatError && cause.code === "REVISION_CONFLICT")
        this.emitChanged(params.threadId ?? null);
      if (cause instanceof HostChatError && cause.effect === "none")
        throw cause;
      throw new Error(unknownOutcome());
    }
  }
}

const backends = new Map<string, RemoteChatBackend>();
/** One backend per remote workspace, so its thread views survive reconnects. */
export function remoteChatBackend(hostId: string, workspaceId: string) {
  const key = `${hostId}:${workspaceId}`;
  let backend = backends.get(key);
  if (!backend) {
    backend = new RemoteChatBackend(hostId, workspaceId);
    backends.set(key, backend);
  }
  return backend;
}
