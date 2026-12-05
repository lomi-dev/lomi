import assert from "node:assert/strict";
import test from "node:test";
import {
  REMOTE_NEW_CHAT_TAB,
  REMOTE_PREVIEW_TAB,
  remoteChatTabId,
  remoteOpenItems,
  remoteSideTabs,
  remoteHostChatTabs,
  hostChatTabFor,
  remoteWorkspace,
} from "./remote-workspace-model.ts";
import type { Split, TerminalTab } from "./model.ts";

const context = {
  workspaceId: "w",
  workspaceEpoch: "1",
  runtimeId: "r",
  runtimeGeneration: "1",
  hostAccessEpoch: "1",
  grantRevision: "1",
};
const pane = (paneId: string, state = "running") => ({
  kind: "pane",
  pane: {
    paneId,
    state,
    session:
      state === "running"
        ? {
            paneId,
            profile: "lomi-rust-grid-v1-experimental",
            sessionEpoch: `e-${paneId}`,
            sessionId: `s-${paneId}`,
            workspace: context,
          }
        : null,
  },
});
const hostTabs = [
  { tabId: "t1", name: "Stopped", layout: pane("p0", "stopped") },
  {
    tabId: "t2",
    name: "Terminal 1",
    layout: {
      kind: "split",
      axis: "horizontal",
      first: pane("p1"),
      second: {
        kind: "split",
        axis: "vertical",
        first: pane("p2"),
        second: pane("p3"),
      },
    },
  },
];

test("remoteWorkspace maps Host tabs and panes to terminal tabs with Host ids", () => {
  const { workspace, panes } = remoteWorkspace("w", "Repo", hostTabs);
  assert.equal(workspace.tabs.length, 2);
  // A running tab is selected before a stopped first tab.
  assert.equal(workspace.activeTabId, "t2");
  const tab = workspace.tabs[1] as TerminalTab;
  assert.equal(tab.customTitle, "Terminal 1");
  assert.equal(tab.activePaneId, "p1");
  const split = tab.layout as Split;
  assert.equal(split.axis, "horizontal");
  assert.equal(split.ratio, 0.5);
  assert.deepEqual(split.first, { type: "terminal", id: "p1", cwd: "" });
  assert.equal((split.second as Split).axis, "vertical");
  assert.deepEqual(
    panes.map((p) => [
      p.paneId,
      p.tabId,
      p.state,
      p.terminal?.sessionEpoch ?? null,
    ]),
    [
      ["p0", "t1", "stopped", null],
      ["p1", "t2", "running", "e-p1"],
      ["p2", "t2", "running", "e-p2"],
      ["p3", "t2", "running", "e-p3"],
    ],
  );
});

test("remoteWorkspace keeps this device's selection and split ratios", () => {
  const first = remoteWorkspace("w", "Repo", hostTabs).workspace;
  const tab = first.tabs[1] as TerminalTab;
  const arranged = {
    ...first,
    activeTabId: "t1",
    tabs: [
      first.tabs[0],
      {
        ...tab,
        activePaneId: "p3",
        layout: { ...(tab.layout as Split), ratio: 0.3 },
      },
    ],
  };
  const next = remoteWorkspace("w", "Repo", hostTabs, arranged).workspace;
  assert.equal(next.activeTabId, "t1");
  const kept = next.tabs[1] as TerminalTab;
  assert.equal(kept.activePaneId, "p3");
  assert.equal((kept.layout as Split).ratio, 0.3);
  // A closed pane or tab falls back to the Host's defaults.
  const fewer = remoteWorkspace("w", "Repo", [hostTabs[1]], arranged).workspace;
  assert.equal(fewer.activeTabId, "t2");
});

test("remoteWorkspace rejects an invalid Host layout", () => {
  assert.throws(() =>
    remoteWorkspace("w", "Repo", [
      { tabId: "t", name: "x", layout: { kind: "grid" } },
    ]),
  );
});

test("side tabs list Host chats, a just-created thread, the new-chat form and the preview", () => {
  const tabs = remoteSideTabs(
    [
      { threadId: "a", title: "Fix build" },
      { threadId: "b", title: "" },
      { threadId: "c", title: "Closed here" },
    ],
    new Set(["c"]),
    { created: "d", newChat: true, preview: "README.md" },
  );
  assert.deepEqual(
    tabs.map((tab) => [tab.id, tab.customTitle ?? tab.title]),
    [
      [remoteChatTabId("a"), "Fix build"],
      [remoteChatTabId("b"), "New chat"],
      [remoteChatTabId("d"), "New chat"],
      [REMOTE_NEW_CHAT_TAB, "New chat"],
      [REMOTE_PREVIEW_TAB, "README.md"],
    ],
  );
  // A created thread the directory already reports is not listed twice; a closed one stays hidden.
  assert.equal(
    remoteSideTabs([{ threadId: "a", title: "x" }], new Set(), { created: "a" })
      .length,
    1,
  );
  assert.equal(remoteSideTabs([], new Set(["d"]), { created: "d" }).length, 0);
});

test("remoteOpenItems lists terminal panes then side tabs with the active one marked", () => {
  const { workspace } = remoteWorkspace("w", "W", hostTabs);
  const side = remoteSideTabs(
    [
      { threadId: "a", title: "A" },
      { threadId: "b", title: "B" },
    ],
    new Set(),
    {},
  );
  const chats = [
    { threadId: "a", state: "Generating" },
    { threadId: "b", state: "Idle" },
  ];
  const items = remoteOpenItems(workspace, side, undefined, chats);
  const terminals = items.filter((entry) => entry.item.type === "terminal");
  assert.equal(items.length, terminals.length + 2);
  assert.deepEqual(
    terminals.map((entry) => entry.terminalIndex),
    terminals.map((_, index) => index),
  );
  assert.equal(items.filter((entry) => entry.active).length, 1);
  assert.deepEqual(
    items.slice(terminals.length).map((entry) => entry.generating),
    [true, false],
  );
  const shown = remoteOpenItems(workspace, side, remoteChatTabId("b"), chats);
  assert.deepEqual(
    shown.filter((entry) => entry.active).map((entry) => entry.item.id),
    [remoteChatTabId("b")],
  );
});

test("Host chat tabs keep Host order and map to UI ids in one place", () => {
  const host = [
    { tabId: "t1", threadId: null },
    { tabId: "t2", threadId: "abc" },
  ];
  const tabs = remoteHostChatTabs(host, [{ threadId: "abc", title: "Fix" }]);
  assert.deepEqual(
    tabs.map((tab) => [tab.id, tab.customTitle]),
    [
      [`${REMOTE_NEW_CHAT_TAB}:t1`, undefined],
      [remoteChatTabId("abc"), "Fix"],
    ],
  );
  assert.equal(hostChatTabFor(host, tabs[0].id)?.tabId, "t1");
  assert.equal(hostChatTabFor(host, remoteChatTabId("abc"))?.tabId, "t2");
});
