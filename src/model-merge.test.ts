import assert from "node:assert/strict";
import test from "node:test";
import {
  layoutPanes,
  mergeTabs,
  movePaneToTab,
  newBrowserTab,
  newTab,
  type FileTab,
  type Tab,
  type Workspace,
} from "./model.ts";

const size = { width: 1000, height: 800 };
const file = (id: string): FileTab => ({
  type: "file",
  id,
  title: "README.md",
  root: "/p",
  relative: "README.md",
});
const ws = (tabs: Tab[]): Workspace => ({
  id: "w",
  name: "W",
  tabs,
  activeTabId: tabs[0].id,
});

test("browser and file tabs accept other panels and give them back", () => {
  const targets = [newBrowserTab("https://lomi.dev"), file("f1")];
  const sources = [newTab("/p", "sh"), newBrowserTab(), file("f2")];
  for (const target of targets)
    for (const source of sources) {
      const name = `${source.type} into ${target.type}`;
      const merged = mergeTabs(
        ws([target, source]),
        source.id,
        target.id,
        "right",
        size,
        "sh",
      );
      assert.equal(merged.tabs.length, 1, name);
      const tab = merged.tabs[0];
      assert.ok(tab.type === "terminal", name);
      assert.equal(merged.activeTabId, tab.id, name);
      assert.equal(tab.profileId, "sh", name);
      const moved = source.type === "terminal" ? source.layout : source;
      assert.deepEqual(layoutPanes(tab.layout), [target, moved], name);

      const split = movePaneToTab(
        merged,
        tab.id,
        target.id,
        { type: "new-tab", beforeId: null },
        size,
      );
      assert.equal(split.tabs.length, 2, name);
      assert.deepEqual(split.tabs[1], target, name);
    }
});

test("diff and commit tabs stay on their own", () => {
  const commit: Tab = {
    type: "commit",
    id: "c",
    title: "Commit",
    root: "/p",
    commit: "abc",
  };
  const workspace = ws([commit, file("f1")]);
  assert.equal(mergeTabs(workspace, "f1", "c", "right", size), workspace);
  assert.equal(mergeTabs(workspace, "c", "f1", "right", size), workspace);
});
