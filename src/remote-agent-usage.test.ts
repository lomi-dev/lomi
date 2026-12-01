import assert from "node:assert/strict";
import { test } from "node:test";
import { hostUsage, type HostUsageReport } from "./remote-agent-usage.ts";

const report = (cli: string, permille: number | null): HostUsageReport => ({
  cli,
  accountKey: "ab12",
  status: "ready",
  windows: [
    {
      label: "5-hour",
      remainingPermille: permille,
      resetsAtMs: "1800000000000",
      windowSeconds: "18000",
    },
  ],
  updatedMs: "1700000000000",
  retryAtMs: null,
  message: null,
});

test("maps Host reports to remaining-percent entries keyed per session", () => {
  const { targets, entries } = hostUsage([
    report("claude", 424),
    report("aider", 10),
    report("codex", null),
  ]);
  assert.deepEqual(
    targets.map(({ id, process }) => [id, process.cli, process.pid]),
    [
      ["host:0", "claude", 0],
      ["host:2", "codex", 0],
    ],
  );
  assert.equal(entries[0].windows[0].remainingPercent, 42.4);
  assert.equal(entries[0].windows[0].resetsAt, 1_800_000_000_000);
  assert.equal(entries[0].windows[0].windowSeconds, 18_000);
  assert.equal(entries[0].updatedAt, 1_700_000_000_000);
  assert.equal(entries[0].accountKey, "ab12");
  assert.equal(entries[1].windows[0].remainingPercent, null);
  assert.equal(entries[1].id, "host:2");
});

test("keys a Host terminal's report by its pane, as the pane's CLI state", () => {
  const { entries } = hostUsage([
    { ...report("claude", 0), paneId: "p1" },
    report("codex", 500),
  ]);
  assert.deepEqual(
    entries.map((entry) => entry.id),
    ["pane:p1", "host:1"],
  );
});
