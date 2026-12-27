import type { CliAgent } from "../cli-agents.ts";
import { upsertActivity } from "./activity.ts";
import type {
  Activity,
  ActivityDiff,
  Approval,
  Attachment,
  ChatSettings,
  CliModel,
  CliStatus,
  ErrorKind,
  MessageState,
  RunState,
  ThreadMessage,
  ThreadStreamEvent,
  ThreadSummary,
} from "./types.ts";

/** Host chat shapes (remote-contracts `ChatThread`, `ChatMessage`, `ChatProvider`). */
export interface HostThread {
  threadId: string;
  title: string;
  kind: "api" | "cli";
  providerId: string;
  model: string;
  effort?: string | null;
  permissions: "read-only" | "edit" | "full";
  workspaceMode: "project" | "private";
  revision: string;
  streaming: boolean;
  runState: RunState;
  createdMs: string;
  updatedMs: string;
}
export interface HostAttachment {
  attachmentId: string;
  kind: "image" | "pdf" | "text";
  mime: string;
  name: string;
  size: string;
}
export interface HostActivity {
  id: string;
  kind: Activity["kind"];
  title: string;
  status: Activity["status"];
  /** UTF-16 offset into the message content, decimal. */
  at: string;
  detail?: string | null;
  diff?: ActivityDiff | null;
  approval?: Approval | null;
  question?: {
    requestId: string;
    items: NonNullable<Activity["question"]>["items"];
    state: NonNullable<Activity["question"]>["state"];
    answers?: { id: string; values: string[] }[] | null;
  } | null;
}
export interface HostUsage {
  inputTokens: string;
  outputTokens: string;
  cachedInputTokens: string;
  /** Millionths of a US dollar. */
  costMicroUsd?: string | null;
}
export interface HostTurnChanges {
  files: {
    path: string;
    status: "added" | "modified" | "deleted" | "renamed";
    additions: number;
    deletions: number;
    binary: boolean;
    agent: boolean;
    undone: boolean;
  }[];
  undone: boolean;
}
export interface HostMessage {
  messageId: string;
  seq: string;
  role: "user" | "assistant";
  content: string;
  state: MessageState;
  providerId: string;
  model: string;
  streamSeq: string;
  stopReason?: string | null;
  error?: string | null;
  errorKind?: ErrorKind | null;
  retryAtMs?: string | null;
  createdMs: string;
  attachments: HostAttachment[];
  truncated: boolean;
  activity: HostActivity[];
  usage?: HostUsage | null;
  changes?: HostTurnChanges | null;
}
export interface HostProvider {
  providerId: string;
  kind: "api" | "cli";
  name: string;
  cli?: string | null;
  models: { modelId: string; name: string }[];
  efforts: string[];
  loggedIn?: boolean | null;
  readOnlyEnforced: boolean;
}
export type HostFrame =
  | {
      type: "snapshot";
      messageId: string;
      part: number;
      last: boolean;
      state: MessageState;
      streamSeq: string;
      text: string;
    }
  | { type: "delta"; messageId: string; seq: string; text: string }
  | { type: "activity"; messageId: string; activity: HostActivity }
  | { type: "message"; message: HostMessage }
  | { type: "thread"; thread: HostThread }
  | { type: "threadDeleted"; threadId: string }
  | { type: "resync"; reason: string };

const activeState = (state: MessageState) =>
  state === "committed" || state === "dispatching" || state === "streaming";

export const hostThread = (
  thread: HostThread,
  project: string,
): ThreadSummary => ({
  threadId: thread.threadId,
  project,
  kind: thread.kind,
  instanceId: thread.providerId,
  model: thread.model,
  title: thread.title,
  cwd: null,
  revision: Number(thread.revision),
  createdMs: Number(thread.createdMs),
  updatedMs: Number(thread.updatedMs),
  streaming: thread.streaming,
  effort: thread.effort ?? null,
  permissions: thread.permissions,
  workspace: thread.workspaceMode,
});

export const hostAttachment = (file: HostAttachment): Attachment => ({
  id: file.attachmentId,
  name: file.name,
  mime: file.mime,
  kind: file.kind,
  size: Number(file.size),
});

/** `chat.answer` answers: the local answer map as Host items; null declines. */
export const hostAnswers = (answers: Record<string, string[]> | null) =>
  answers
    ? Object.entries(answers).map(([id, values]) => ({ id, values }))
    : null;

export function hostActivity(activity: HostActivity): Activity {
  const { question, approval } = activity;
  return {
    id: activity.id,
    kind: activity.kind,
    title: activity.title,
    status: activity.status,
    at: Number(activity.at),
    detail: activity.detail ?? null,
    diff: activity.diff ?? null,
    ...(approval && { approval }),
    ...(question && {
      question: {
        requestId: question.requestId,
        items: question.items,
        state: question.state,
        ...(question.answers && {
          answers: Object.fromEntries(
            question.answers.map((answer) => [answer.id, answer.values]),
          ),
        }),
      },
    }),
  };
}

/**
 * The Host's delta seqs count its own stream chunks, not the stored `streamSeq`, so a
 * running reply shows only live text (empty content, seq 0) and a settled one only its
 * stored content (a seq no delta reaches).
 */
export function hostMessage(message: HostMessage): ThreadMessage {
  // The Host stores the user's own messages as `committed`: only a reply is a running turn.
  const reply = message.role === "assistant";
  const active = reply && activeState(message.state);
  return {
    messageId: message.messageId,
    seq: Number(message.seq),
    role: message.role,
    content: active ? "" : message.content,
    state:
      reply && message.state === "committed" ? "dispatching" : message.state,
    instanceId: message.providerId,
    model: message.model,
    streamSeq: active ? 0 : Number.MAX_SAFE_INTEGER,
    stopReason: message.stopReason ?? null,
    error: message.error ?? null,
    errorKind: message.errorKind ?? null,
    retryAtMs: message.retryAtMs ? Number(message.retryAtMs) : null,
    createdMs: Number(message.createdMs),
    attachments: message.attachments.map(hostAttachment),
    activity: (message.activity ?? []).map(hostActivity),
    usage: message.usage
      ? {
          inputTokens: Number(message.usage.inputTokens),
          outputTokens: Number(message.usage.outputTokens),
          cachedInputTokens: Number(message.usage.cachedInputTokens),
          costUsd:
            message.usage.costMicroUsd == null
              ? null
              : Number(message.usage.costMicroUsd) / 1e6,
        }
      : null,
    changes: message.changes ?? null,
  };
}

/**
 * Chat settings of a Host: its providers, with this device's behavior and defaults
 * (the defaults apply only where they name a Host provider).
 */
export function hostSettings(
  providers: readonly HostProvider[],
  local: ChatSettings | undefined,
): ChatSettings {
  return {
    version: local?.version ?? 1,
    revision: 0,
    cliProviders: providers
      .filter((provider) => provider.kind === "cli" && provider.cli)
      .map((provider) => ({
        instanceId: provider.providerId,
        cli: provider.cli as CliAgent,
        label: provider.name,
        enabled: true,
        models: [],
      })),
    apiProviders: providers
      .filter((provider) => provider.kind === "api")
      .map((provider) => ({
        instanceId: provider.providerId,
        // shortcut: the Host does not report the API kind; the generic icon is shown.
        kind: "openai-compatible",
        label: provider.name,
        accentColor: null,
        enabled: provider.loggedIn !== false,
        baseUrl: "",
        headers: [],
        models: provider.models.map((model) => ({
          id: model.modelId,
          source: "fetched",
          enabled: true,
          favorite: false,
        })),
        apiKeySet: provider.loggedIn !== false,
      })),
    defaults: local?.defaults ?? {
      instanceId: null,
      model: null,
      effort: null,
      fallback: null,
      permissions: "read-only",
      workspace: "project",
    },
    behavior: local?.behavior ?? {
      sendKey: "enter",
      systemInstructions: "",
      maxOutputTokens: null,
    },
    autoDetected: [],
  };
}

const hostCli = (providers: readonly HostProvider[], cli: string) =>
  providers.find((provider) => provider.kind === "cli" && provider.cli === cli);

/** `ai_cli_status` of a Host CLI: the Host lists only CLIs it found. */
export function hostCliStatus(
  providers: readonly HostProvider[],
  cli: CliAgent,
): CliStatus {
  const provider = hostCli(providers, cli);
  return {
    cli,
    binaryPath: provider ? "Host" : null,
    version: null,
    signedIn: provider?.loggedIn ?? null,
    login: "",
    plan: null,
    error: null,
  };
}

/** `ai_cli_models` of a Host CLI; the Host reports efforts per provider. */
export const hostCliModels = (
  providers: readonly HostProvider[],
  cli: CliAgent,
): CliModel[] => {
  const provider = hostCli(providers, cli);
  return (provider?.models ?? []).map((model) => ({
    id: model.modelId,
    label: model.name,
    efforts: provider!.efforts,
  }));
};

/** Text of a running reply forwarded to the views so far. */
export interface FollowedLive {
  messageId: string;
  seq: number;
  text: string;
}

export interface FollowerOutput {
  event(event: ThreadStreamEvent): void;
  message(message: ThreadMessage): void;
  thread(thread: HostThread): void;
  /** Stored state changed in a way the stream does not carry: refresh. */
  changed(): void;
  resubscribe(): void;
}

/**
 * Turns one thread's Host chat stream into the local engine's stream events. Snapshots
 * (sent on every subscribe) continue the forwarded text with one delta, so a resync or
 * reconnect neither repeats nor loses text.
 */
export class ChatFollower {
  live?: FollowedLive;
  /** Activities of the running replies, by message id. */
  readonly activity = new Map<string, Activity[]>();
  private parts?: {
    messageId: string;
    streamSeq: string;
    text: string;
    next: number;
  };
  /** After a resync, deltas wait for the new subscription's snapshot. */
  awaitingSnapshot = false;

  private readonly out: FollowerOutput;

  constructor(out: FollowerOutput) {
    this.out = out;
  }

  /** Cursor for a (re)subscribe. */
  cursor() {
    return this.live
      ? { messageId: this.live.messageId, streamSeq: String(this.live.seq) }
      : null;
  }

  handle(frame: HostFrame) {
    switch (frame.type) {
      case "resync":
        return this.resync();
      case "thread":
        return this.out.thread(frame.thread);
      case "threadDeleted":
        return this.out.changed();
      case "message": {
        const message = hostMessage(frame.message);
        if (!activeState(frame.message.state)) {
          this.activity.delete(message.messageId);
          if (this.live?.messageId === message.messageId) this.live = undefined;
        }
        return this.out.message(message);
      }
      case "activity": {
        // Always the full current state: safe to apply in any order.
        const activity = hostActivity(frame.activity);
        this.activity.set(
          frame.messageId,
          upsertActivity(this.activity.get(frame.messageId) ?? [], activity),
        );
        return this.out.event({
          type: "activity",
          messageId: frame.messageId,
          activity,
        });
      }
      case "snapshot":
        return this.snapshot(frame);
      case "delta":
        return this.delta(frame);
    }
  }

  private resync() {
    this.parts = undefined;
    this.awaitingSnapshot = true;
    this.out.resubscribe();
  }

  private snapshot(frame: Extract<HostFrame, { type: "snapshot" }>) {
    if (frame.part === 0)
      this.parts = {
        messageId: frame.messageId,
        streamSeq: frame.streamSeq,
        text: "",
        next: 0,
      };
    const parts = this.parts;
    if (
      !parts ||
      parts.messageId !== frame.messageId ||
      parts.streamSeq !== frame.streamSeq ||
      parts.next !== frame.part
    )
      return this.resync();
    parts.text += frame.text;
    parts.next++;
    if (!frame.last) return;
    this.parts = undefined;
    this.awaitingSnapshot = false;
    const seq = Number(frame.streamSeq);
    if (!activeState(frame.state)) {
      this.activity.delete(frame.messageId);
      if (this.live?.messageId === frame.messageId) this.live = undefined;
      return this.out.changed();
    }
    const known =
      this.live?.messageId === frame.messageId ? this.live : undefined;
    this.live = { messageId: frame.messageId, seq, text: parts.text };
    if (known && !parts.text.startsWith(known.text)) return this.out.changed();
    const text = parts.text.slice(known?.text.length ?? 0);
    if (text && seq > (known?.seq ?? 0))
      this.out.event({ type: "delta", messageId: frame.messageId, seq, text });
  }

  private delta(frame: Extract<HostFrame, { type: "delta" }>) {
    const seq = Number(frame.seq);
    // A reply that starts after a resubscribe has no snapshot to wait for.
    if (seq === 1 && !this.parts && this.live?.messageId !== frame.messageId)
      this.awaitingSnapshot = false;
    // A pending snapshot already covers older deltas.
    if (this.parts || this.awaitingSnapshot) return;
    let live = this.live;
    // A reply that started after the subscription begins at seq 1.
    if ((!live || live.messageId !== frame.messageId) && seq === 1)
      live = { messageId: frame.messageId, seq: 0, text: "" };
    if (!live || live.messageId !== frame.messageId) return this.resync();
    if (seq <= live.seq) return;
    if (seq !== live.seq + 1) return this.resync();
    this.live = { ...live, seq, text: live.text + frame.text };
    this.out.event({
      type: "delta",
      messageId: frame.messageId,
      seq,
      text: frame.text,
    });
  }
}
