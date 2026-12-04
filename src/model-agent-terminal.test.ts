import assert from "node:assert/strict";
import test from "node:test";
import { layoutPanes, newNamedTerminalTab, tabTitle } from "./model.ts";

test("an agent terminal names its lone pane like its tab", () => {
  const tab = newNamedTerminalTab({
    id: "t",
    paneId: "p",
    cwd: "/w",
    profileId: "sh",
    title: "Dev server",
  });
  assert.equal(tabTitle(tab), "Dev server");
  assert.deepEqual(
    layoutPanes(tab.layout).map((pane) => [pane.id, pane.customTitle]),
    [["p", "Dev server"]],
  );
  assert.equal(tab.activePaneId, "p");
});
