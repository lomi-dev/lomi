import assert from "node:assert/strict";
import test from "node:test";
import { allows, remoteRows, unnamedHostIds } from "./remote-workspace-rows.ts";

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

test("remoteRows exposes capabilities and manage", () => {
  const host = (access?: { capabilities: string[] } | null) => ({
    id: "aaaaaaaa-1",
    name: "H",
    online: true,
    access,
    workspaces: [{ id: "w", name: "W" }],
  });
  const row = (access?: { capabilities: string[] } | null) =>
    remoteRows([host(access)])[0];
  assert.deepEqual([row().capabilities, row().manage], [null, true]);
  assert.deepEqual([row(null).capabilities, row(null).manage], [null, true]);
  assert.deepEqual(
    [
      row({ capabilities: ["terminal.read"] }).capabilities,
      row({ capabilities: ["terminal.read"] }).manage,
    ],
    [["terminal.read"], false],
  );
  assert.equal(row({ capabilities: ["terminal.manage"] }).manage, true);
});

test("allows treats unknown capabilities as allowed", () => {
  assert.equal(allows(null, "x"), true);
  assert.equal(allows(["x"], "x"), true);
  assert.equal(allows(["y"], "x"), false);
  assert.equal(allows([], "x"), false);
});

test("unnamedHostIds lists online pinned Hosts missing a name", () => {
  const host = (
    id: string,
    name: string | null,
    w: string | null,
    extra = {},
  ) => ({
    id,
    name,
    online: true,
    workspaces: [{ id: "w", name: w }],
    ...extra,
  });
  assert.deepEqual(
    unnamedHostIds([
      host("a", "Studio", "App"),
      host("b", null, "App"),
      host("c", "Studio", null),
      host("d", null, null, { online: false }),
      host("e", null, null, { pinMismatch: true }),
    ]),
    ["b", "c"],
  );
});
