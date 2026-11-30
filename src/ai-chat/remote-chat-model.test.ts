import assert from "node:assert/strict";
import test from "node:test";
import {
  ChatFollower,
  hostAnswers,
  hostCliModels,
  hostCliStatus,
  hostMessage,
  hostSettings,
  hostThread,
  type HostActivity,
  type HostFrame,
  type HostMessage,
  type HostProvider,
  type HostThread,
} from "./remote-chat-model.ts";
import type { ThreadMessage, ThreadStreamEvent } from "./types.ts";

const thread: HostThread = {
  threadId: "t1",
  title: "Hi",
  kind: "cli",
  providerId: "claude-code",
  model: "sonnet",
  effort: null,
  permissions: "read-only",
  workspaceMode: "project",
  revision: "7",
  streaming: false,
  runState: "idle",
  createdMs: "100",
  updatedMs: "200",
};
const message = (patch: Partial<HostMessage> = {}): HostMessage => ({
  messageId: "m1",
  seq: "2",
  role: "assistant",
  content: "stored",
  state: "completed",
  providerId: "claude-code",
  model: "sonnet",
  streamSeq: "40",
  createdMs: "300",
  attachments: [
    {
      attachmentId: "a1",
      kind: "image",
      mime: "image/png",
      name: "x.png",
      size: "12",
    },
  ],
  truncated: false,
  activity: [],
  ...patch,
});
const providers: HostProvider[] = [
  {
    providerId: "claude-code",
    kind: "cli",
    name: "Claude Code",
    cli: "claude",
    models: [{ modelId: "sonnet", name: "Sonnet" }],
    efforts: ["low", "high"],
    loggedIn: true,
    readOnlyEnforced: false,
  },
  {
    providerId: "openai",
    kind: "api",
    name: "OpenAI",
    models: [{ modelId: "gpt", name: "gpt" }],
    efforts: [],
    loggedIn: false,
    readOnlyEnforced: true,
  },
];

test("Host threads and messages take the local shapes", () => {
  const summary = hostThread(thread, "/remote");
  assert.equal(summary.instanceId, "claude-code");
  assert.equal(summary.revision, 7);
  assert.equal(summary.workspace, "project");
  assert.equal(summary.project, "/remote");

  const settled = hostMessage(message());
  assert.equal(settled.content, "stored");
  assert.equal(settled.instanceId, "claude-code");
  assert.deepEqual(settled.attachments[0], {
    id: "a1",
    name: "x.png",
    mime: "image/png",
    kind: "image",
    size: 12,
  });
  // No Host delta seq reaches a settled message: it shows its stored text.
  assert.equal(settled.streamSeq, Number.MAX_SAFE_INTEGER);

  const running = hostMessage(message({ state: "committed", content: "part" }));
  assert.equal(running.state, "dispatching");
  assert.equal(running.content, "");
  assert.equal(running.streamSeq, 0);

  // The Host stores the user's own message as `committed`: it keeps its text and is not a running turn.
  const user = hostMessage(
    message({ role: "user", state: "committed", content: "hej" }),
  );
  assert.equal(user.content, "hej");
  assert.equal(user.state, "committed");
});

test("Host providers become settings, CLI statuses and models", () => {
  const settings = hostSettings(providers, undefined);
  assert.deepEqual(
    settings.cliProviders.map((item) => [item.instanceId, item.cli]),
    [["claude-code", "claude"]],
  );
  assert.equal(settings.apiProviders[0].enabled, false);
  assert.equal(settings.defaults.permissions, "read-only");
  assert.equal(hostCliStatus(providers, "claude").signedIn, true);
  assert.equal(hostCliStatus(providers, "codex").binaryPath, null);
  assert.deepEqual(hostCliModels(providers, "claude"), [
    { id: "sonnet", label: "Sonnet", efforts: ["low", "high"] },
  ]);
});

function follower() {
  const events: ThreadStreamEvent[] = [];
  const messages: ThreadMessage[] = [];
  let changed = 0;
  let resubscribed = 0;
  const follow = new ChatFollower({
    event: (event) => events.push(event),
    message: (item) => messages.push(item),
    thread: () => {},
    changed: () => changed++,
    resubscribe: () => resubscribed++,
  });
  return {
    follow,
    events,
    messages,
    counts: () => ({ changed, resubscribed }),
  };
}
const delta = (seq: number, text: string): HostFrame => ({
  type: "delta",
  messageId: "m1",
  seq: String(seq),
  text,
});
const snapshot = (
  streamSeq: number,
  text: string,
  state: HostMessage["state"] = "streaming",
): HostFrame => ({
  type: "snapshot",
  messageId: "m1",
  part: 0,
  last: true,
  state,
  streamSeq: String(streamSeq),
  text,
});

test("deltas of a new reply stream in order; gaps resubscribe", () => {
  const { follow, events, counts } = follower();
  follow.handle(delta(1, "Hel"));
  follow.handle(delta(2, "lo"));
  follow.handle(delta(2, "lo"));
  assert.deepEqual(
    events.map((event) => event.type === "delta" && [event.seq, event.text]),
    [
      [1, "Hel"],
      [2, "lo"],
    ],
  );
  follow.handle(delta(4, "!"));
  assert.equal(counts().resubscribed, 1);
  // Deltas wait for the new subscription's snapshot, which continues the text once.
  follow.handle(delta(5, "?"));
  follow.handle(snapshot(5, "Hello world"));
  assert.deepEqual(events.at(-1), {
    type: "delta",
    messageId: "m1",
    seq: 5,
    text: " world",
  });
  assert.deepEqual(follow.cursor(), { messageId: "m1", streamSeq: "5" });
  follow.handle(delta(6, "."));
  assert.equal(follow.live?.text, "Hello world.");
});

test("a settled snapshot or message ends the followed reply", () => {
  const { follow, messages, counts } = follower();
  follow.handle(snapshot(3, "Partial"));
  assert.equal(follow.live?.text, "Partial");
  follow.handle({ type: "message", message: message({ content: "Done" }) });
  assert.equal(follow.live, undefined);
  assert.equal(messages[0].content, "Done");
  follow.handle(snapshot(3, "Done", "completed"));
  assert.equal(counts().changed, 1);
});

test("split snapshots assemble; a broken sequence resubscribes", () => {
  const { follow, events, counts } = follower();
  follow.handle({ ...snapshot(2, "ab"), last: false } as HostFrame);
  follow.handle({ ...snapshot(2, "cd"), part: 1 } as HostFrame);
  assert.equal(follow.live?.text, "abcd");
  assert.equal(events.length, 1);
  follow.handle({ ...snapshot(2, "x"), part: 3 } as HostFrame);
  assert.equal(counts().resubscribed, 1);
});

test("a reply that starts after a resubscribe streams without a snapshot", () => {
  const { follow, events } = follower();
  follow.handle({ type: "resync", reason: "gap" });
  follow.handle(delta(1, "New"));
  assert.equal(events.length, 1);
  assert.equal(follow.live?.text, "New");
});

const question: HostActivity = {
  id: "q1",
  kind: "question",
  title: "Color",
  status: "completed",
  at: "4",
  detail: null,
  diff: null,
  approval: null,
  question: {
    requestId: "Q1",
    items: [
      {
        id: "Color?",
        header: "Color",
        question: "Color?",
        options: [{ label: "Red", description: "" }],
        multiSelect: false,
        allowOther: true,
        secret: false,
      },
    ],
    state: "answered",
    answers: [{ id: "Color?", values: ["Red"] }],
  },
};
const edit: HostActivity = {
  id: "toolu_1",
  kind: "edit",
  title: "Edit a.rs",
  status: "running",
  at: "12",
  detail: null,
  diff: { path: "a.rs", before: null, after: "x" },
  approval: { requestId: "R1", state: "pending", canRemember: true },
  question: null,
};

test("Host message extras take the local shapes", () => {
  const failed = hostMessage(
    message({
      state: "failed",
      error: "Slow down",
      errorKind: "rate_limit",
      retryAtMs: "1700000000000",
      activity: [question, edit],
      usage: {
        inputTokens: "10",
        outputTokens: "5",
        cachedInputTokens: "2",
        costMicroUsd: "1200",
      },
      changes: {
        undone: false,
        files: [
          {
            path: "a.rs",
            status: "modified",
            additions: 1,
            deletions: 0,
            binary: false,
            agent: true,
            undone: false,
          },
        ],
      },
    }),
  );
  assert.equal(failed.errorKind, "rate_limit");
  assert.equal(failed.retryAtMs, 1_700_000_000_000);
  assert.deepEqual(failed.usage, {
    inputTokens: 10,
    outputTokens: 5,
    cachedInputTokens: 2,
    costUsd: 0.0012,
  });
  assert.equal(failed.changes?.files[0].path, "a.rs");
  // Answers become the local map; a null approval or question is left out.
  assert.deepEqual(failed.activity?.[0], {
    id: "q1",
    kind: "question",
    title: "Color",
    status: "completed",
    at: 4,
    detail: null,
    diff: null,
    question: {
      requestId: "Q1",
      items: question.question!.items,
      state: "answered",
      answers: { "Color?": ["Red"] },
    },
  });
  assert.deepEqual(failed.activity?.[1].approval, {
    requestId: "R1",
    state: "pending",
    canRemember: true,
  });
  assert.equal(failed.activity?.[1].at, 12);
  assert.equal("question" in failed.activity![1], false);

  const plain = hostMessage(
    message({
      usage: {
        inputTokens: "1",
        outputTokens: "1",
        cachedInputTokens: "0",
        costMicroUsd: null,
      },
    }),
  );
  assert.equal(plain.usage?.costUsd, null);
  assert.equal(plain.errorKind, null);
  assert.equal(plain.retryAtMs, null);
  assert.equal(plain.changes, null);
});

test("answers go to the Host as items; null declines", () => {
  assert.deepEqual(hostAnswers({ a: ["x", "y"], b: [] }), [
    { id: "a", values: ["x", "y"] },
    { id: "b", values: [] },
  ]);
  assert.equal(hostAnswers(null), null);
});

test("activity frames upsert by id until the reply settles", () => {
  const { follow, events } = follower();
  follow.handle(delta(1, "Hi"));
  follow.handle({ type: "activity", messageId: "m1", activity: edit });
  follow.handle({
    type: "activity",
    messageId: "m1",
    activity: {
      ...edit,
      status: "completed",
      approval: { requestId: "R1", state: "allowed", canRemember: true },
    },
  });
  assert.deepEqual(
    events
      .filter((event) => event.type === "activity")
      .map((event) => event.type === "activity" && event.activity.status),
    ["running", "completed"],
  );
  const kept = follow.activity.get("m1");
  assert.equal(kept?.length, 1);
  assert.equal(kept?.[0].approval?.state, "allowed");
  follow.handle({ type: "message", message: message({ content: "Done" }) });
  assert.equal(follow.activity.has("m1"), false);
});
