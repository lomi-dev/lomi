import type { Layout, Split, TerminalTab, Workspace } from "./model.ts";
import { layoutPanes } from "./model.ts";
import {
  defaultWorkspacePane,
  defaultWorkspaceTab,
  projectWorkspaceTabs,
  type WorkspacePaneEntry,
  type WorkspacePaneLayout,
} from "../../remote-web/src/remote-workbench.ts";

/** One Host pane as the desktop shows it: its pane id is the desktop pane id. */
export type RemotePane = WorkspacePaneEntry;

/**
 * The desktop workspace of a Host snapshot (`workspace.get`): terminal tabs whose pane and
 * tab ids are the Host's. Only what the user arranged on this device survives a new
 * snapshot: the selected tab, each tab's active pane and the split ratios. The result is
 * never persisted.
 */
export function remoteWorkspace(
  id: string,
  name: string,
  hostTabs: Array<{ tabId: string; name: string; layout: unknown }>,
  previous?: Workspace,
): { workspace: Workspace; panes: RemotePane[] } {
  const projected = projectWorkspaceTabs(hostTabs);
  const ratios = new Map<string, number>();
  const old = new Map<string, TerminalTab>();
  for (const tab of previous?.tabs ?? []) {
    if (tab.type !== "terminal") continue;
    old.set(tab.id, tab);
    const visit = (layout: Layout) => {
      if (layout.type !== "split") return;
      ratios.set(layout.id, layout.ratio);
      visit(layout.first);
      visit(layout.second);
    };
    visit(tab.layout);
  }
  const tabs = projected.map((tab): TerminalTab => {
    const convert = (node: WorkspacePaneLayout, path: string): Layout => {
      if (node.kind === "pane")
        return { type: "terminal", id: node.entry.paneId, cwd: "" };
      const split: Split = {
        type: "split",
        id: `${tab.tabId}:${path}`,
        axis: node.axis,
        ratio: 0,
        first: convert(node.first, `${path}0`),
        second: convert(node.second, `${path}1`),
      };
      split.ratio = ratios.get(split.id) ?? node.ratio;
      return split;
    };
    const layout = convert(tab.layout, "r");
    const kept = old.get(tab.tabId)?.activePaneId;
    return {
      type: "terminal",
      id: tab.tabId,
      title: tab.name,
      // Host names are data, never translation keys.
      customTitle: tab.name,
      profileId: "",
      activePaneId: layoutPanes(layout).some((pane) => pane.id === kept)
        ? kept!
        : (defaultWorkspacePane(tab)?.paneId ?? ""),
      layout,
    };
  });
  const activeTabId = tabs.some((tab) => tab.id === previous?.activeTabId)
    ? previous!.activeTabId
    : (defaultWorkspaceTab(projected)?.tabId ?? "");
  return {
    workspace: { id, name, activeTabId, tabs },
    panes: projected.flatMap((tab) => tab.panes),
  };
}
