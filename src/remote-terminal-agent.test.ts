import assert from "node:assert/strict";
import { test } from "node:test";
import {
  programStatusNotification,
  titleProgramStatus,
} from "./cli-activity.ts";
import {
  remoteAgentNotifications,
  remoteCliActivity,
  remoteProgramStatus,
  type RemoteTerminalAgent,
} from "./remote-terminal-agent.ts";

const agent = (patch: Partial<RemoteTerminalAgent>): RemoteTerminalAgent => ({
  cli: "codex",
  busy: false,
  status: null,
  signal: null,
  signalSeq: 0,
  notices: 0,
  ...patch,
});

test("maps Host reports to the local activity rules", () => {
  const blocked = agent({ status: "state=blocked:app=codex:kind=question" });
  assert.equal(remoteCliActivity("codex", blocked), "attention");
  assert.deepEqual(remoteProgramStatus(blocked), {
    state: "blocked",
    app: "codex",
    kind: "question",
  });
  // A CLI's lifecycle wins over a busy title, but only its own.
  assert.equal(
    remoteCliActivity(
      "codex",
      agent({ status: "state=idle:app=codex", busy: true }),
    ),
    null,
  );
  assert.equal(
    remoteCliActivity(
      "claude",
      agent({ status: "state=error:app=codex", busy: true }),
    ),
    "working",
  );
  assert.equal(
    remoteCliActivity(
      "claude",
      agent({ signal: "777;notify;Lomi;claude;attention" }),
    ),
    "attention",
  );
  assert.equal(
    remoteCliActivity(
      "claude",
      agent({ signal: "777;notify;Lomi;claude;finished", busy: true }),
    ),
    null,
  );
  assert.equal(
    remoteCliActivity("gemini", agent({ signal: "9;4;2;10" })),
    "error",
  );
  assert.equal(
    remoteCliActivity("gemini", agent({ signal: "9;4;0", busy: true })),
    "working",
  );
  // Malformed values are ignored as a local terminal ignores them.
  assert.equal(
    remoteCliActivity("codex", agent({ status: "state=working" })),
    null,
  );
});

test("any known CLI may report its own state, never another CLI's", () => {
  const crush = agent({
    cli: "crush",
    status: "app=crush:state=blocked:kind=permission:progress=40:msg=eA==",
  });
  assert.deepEqual(remoteProgramStatus(crush), {
    state: "blocked",
    app: "crush",
    kind: "permission",
  });
  assert.equal(remoteCliActivity("crush", crush), "attention");
  assert.equal(remoteCliActivity("goose", crush), null);
  for (const status of [
    "state=working:app=vim",
    "state=working:app=crush:id=agent-2",
    "state=napping:app=crush",
  ])
    assert.equal(remoteProgramStatus(agent({ status })), null, status);
  // The protocol's rules: broken pairs are skipped, the last value wins, names may differ.
  assert.deepEqual(
    remoteProgramStatus(
      agent({ status: "state=working:x:app=crush:state=done" }),
    ),
    { state: "done", app: "crush" },
  );
  assert.equal(
    remoteCliActivity(
      "claude",
      agent({ status: "state=working:app=claude-code" }),
    ),
    "working",
  );
  const goose = agent({ cli: "goose", signalSeq: 1 });
  assert.deepEqual(
    remoteAgentNotifications(goose, {
      ...goose,
      signal: "777;notify;Lomi;goose;finished",
      signalSeq: 2,
    }),
    [{ kind: "finished", source: "terminal" }],
  );
});

test("a reported state notifies once, instead of the CLI's own notifications", () => {
  const at = (cli: string, state: string, patch = {}) =>
    agent({ cli, status: `state=${state}:app=${cli}`, ...patch });
  const kinds = (previous: RemoteTerminalAgent, next: RemoteTerminalAgent) =>
    remoteAgentNotifications(previous, next).map(({ kind }) => kind);
  const working = at("codex", "working");
  assert.deepEqual(kinds(working, at("codex", "blocked", { notices: 1 })), [
    "attention",
  ]);
  assert.deepEqual(kinds(working, at("codex", "done", { notices: 1 })), [
    "finished",
  ]);
  assert.deepEqual(kinds(working, at("codex", "idle", { notices: 1 })), []);
  assert.deepEqual(kinds(working, at("codex", "working", { notices: 1 })), []);
  assert.deepEqual(kinds(at("opencode", "working"), at("opencode", "idle")), [
    "finished",
  ]);
  assert.deepEqual(kinds(agent({ cli: "codex" }), at("codex", "blocked")), []);
});

test("Gemini's title marks are its state", () => {
  const working = titleProgramStatus("✦ Working… (lomi)");
  assert.deepEqual(working, { state: "working", app: "gemini" });
  const waiting = titleProgramStatus("✋ Action Required (lomi)");
  assert.equal(programStatusNotification(working, waiting), "attention");
  const ready = titleProgramStatus("◇  Ready (lomi)");
  assert.equal(programStatusNotification(working, ready), "finished");
  assert.equal(titleProgramStatus("✦a"), null);
});

test("counter changes become inbox notifications, never on first sight", () => {
  const first = agent({
    notices: 4,
    signal: "777;notify;Lomi;claude;attention",
    signalSeq: 2,
  });
  assert.deepEqual(remoteAgentNotifications(undefined, first), []);
  assert.deepEqual(remoteAgentNotifications(first, first), []);
  assert.deepEqual(
    remoteAgentNotifications(first, { ...first, notices: 5, signalSeq: 3 }),
    [
      { kind: "attention", source: "claude" },
      { kind: "attention", source: "terminal" },
    ],
  );
  assert.deepEqual(
    remoteAgentNotifications(first, {
      ...first,
      signal: "777;notify;Lomi;claude;working",
      signalSeq: 3,
    }),
    [],
  );
});
