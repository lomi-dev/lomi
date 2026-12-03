import assert from "node:assert/strict";
import { test } from "node:test";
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
  // Codex's lifecycle wins over a busy title; other CLIs ignore OSC 7501.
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
