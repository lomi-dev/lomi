import assert from "node:assert/strict";
import test from "node:test";
import { remoteRows } from "./remote-workspace-rows.ts";

test("remoteRows flattens hosts and falls back to id-based names", () => {
  const rows = remoteRows([
    {
      id: "aaaaaaaa-1",
      name: "Studio",
      online: true,
      workspaces: [
        { id: "w1", name: "App" },
        { id: "w2222222-x", name: null },
      ],
    },
    {
      id: "bbbbbbbb-2",
      name: null,
      online: false,
      pinMismatch: true,
      workspaces: [],
    },
  ]);
  assert.deepEqual(
    rows.map((r) => [r.hostName, r.name, r.online, r.pinMismatch]),
    [
      ["Studio", "App", true, false],
      ["Studio", "Workspace w2222222", true, false],
    ],
  );
});
