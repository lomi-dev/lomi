import assert from "node:assert/strict";
import test from "node:test";
import {
  layoutPanes,
  mergeTabs,
  newTab,
  newThreadTab,
  renameTab,
  renameTabItem,
  type Session,
  type Tab,
} from "./model.ts";

const withTabs = (tabs: Tab[]) =>
  ({ projects: [{ workspaces: [{ tabs }] }] }) as unknown as Session;
const tabsOf = (session: Session) => session.projects[0].workspaces[0].tabs;
const paneTitles = (tab: Tab) =>
  tab.type === "terminal"
    ? layoutPanes(tab.layout).map((pane) => pane.customTitle)
    : [];

test("renameTabItem names a tab, a lone pane with its tab, or one split pane", () => {
  const chat = newThreadTab();
  const [named] = tabsOf(
    renameTabItem(withTabs([chat]), chat.id, chat.id, "A"),
  );
  assert.equal(named.customTitle, "A");

  const lone = newTab("/w", "sh");
  const pane = layoutPanes(lone.layout)[0];
  const [loneNamed] = tabsOf(
    renameTabItem(withTabs([lone]), lone.id, pane.id, "B"),
  );
  assert.equal(loneNamed.customTitle, "B");
  assert.equal(
    loneNamed.type === "terminal" &&
      layoutPanes(loneNamed.layout)[0].customTitle,
    "B",
  );

  const split = newTab("/w", "sh", "Terminal", 2);
  const [first, second] = layoutPanes(split.layout);
  const [splitNamed] = tabsOf(
    renameTabItem(withTabs([split]), split.id, second.id, "C"),
  );
  assert.equal(splitNamed.customTitle, undefined);
  const panes =
    splitNamed.type === "terminal" ? layoutPanes(splitNamed.layout) : [];
  assert.deepEqual(
    panes.map((p) => [p.id, p.customTitle]),
    [
      [first.id, undefined],
      [second.id, "C"],
    ],
  );
});

test("renameTab names a lone pane with its tab in either rename order", () => {
  const lone = newTab("/w", "sh");
  const paneId = layoutPanes(lone.layout)[0].id;
  const [stripLast] = tabsOf(
    renameTab(
      renameTabItem(withTabs([lone]), lone.id, paneId, "Dev server"),
      lone.id,
      "Backend",
    ),
  );
  assert.equal(stripLast.customTitle, "Backend");
  assert.deepEqual(paneTitles(stripLast), ["Backend"]);

  const [listLast] = tabsOf(
    renameTabItem(
      renameTab(withTabs([lone]), lone.id, "Backend"),
      lone.id,
      paneId,
      "Dev server",
    ),
  );
  assert.equal(listLast.customTitle, "Dev server");
  assert.deepEqual(paneTitles(listLast), ["Dev server"]);
});

test("renameTab names only the tab of a terminal split", () => {
  const split = newTab("/w", "sh", "Terminal", 2);
  const [named] = tabsOf(renameTab(withTabs([split]), split.id, "D"));
  assert.equal(named.customTitle, "D");
  assert.deepEqual(paneTitles(named), [undefined, undefined]);
});

test("a merged chat tab keeps tab and pane names apart", () => {
  const target = newThreadTab();
  const source = newThreadTab();
  const [merged] = mergeTabs(
    { id: "w", name: "W", activeTabId: target.id, tabs: [target, source] },
    source.id,
    target.id,
    "right",
    { width: 800, height: 400 },
    "sh",
  ).tabs;
  // mergeTabs keeps the chat's ID on both the tab and its first pane.
  assert.equal(
    merged.type === "terminal" && layoutPanes(merged.layout)[0].id,
    merged.id,
  );

  const [stripNamed] = tabsOf(renameTab(withTabs([merged]), merged.id, "E"));
  assert.equal(stripNamed.customTitle, "E");
  assert.deepEqual(paneTitles(stripNamed), [undefined, undefined]);

  const [listNamed] = tabsOf(
    renameTabItem(withTabs([merged]), merged.id, merged.id, "F"),
  );
  assert.equal(listNamed.customTitle, undefined);
  assert.deepEqual(paneTitles(listNamed), ["F", undefined]);
});
