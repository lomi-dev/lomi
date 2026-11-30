import assert from "node:assert/strict";
import test from "node:test";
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
