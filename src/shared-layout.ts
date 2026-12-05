/** Comparison of a shared workspace's tabs here and on the embedded Host, without I/O. */

/** A running terminal to share and the earlier terminal of its tab it was split from. */
export type SharedTerminal = {
  id: string;
  tabId: string;
  tabName: string;
  nextTo?: string;
  axis?: "horizontal" | "vertical";
};
/** A Host tab layout node; `terminal` is the frontend id of the terminal showing it here. */
export type HostLayoutNode =
  | {
      kind: "pane";
      sessionId: string | null;
      sessionEpoch: string | null;
      terminal: string | null;
      live: boolean;
    }
  | {
      kind: "split";
      axis: "horizontal" | "vertical";
      first: HostLayoutNode;
      second: HostLayoutNode;
    };
export type HostLayoutTab = {
  tabId: string;
  name: string;
  layout: HostLayoutNode;
};

/** A tab's terminals in order, each with the one it follows and the axis between them. */
type LayoutEntry = [string, string | null, string | null];
export function hostTabEntries(layout: HostLayoutNode): LayoutEntry[] {
  const entries: LayoutEntry[] = [];
  const visit = (
    node: HostLayoutNode,
    anchor?: [string, string],
  ): string | undefined => {
    if (node.kind === "split") {
      const last = visit(node.first, anchor);
      return visit(node.second, last ? [last, node.axis] : anchor) ?? last;
    }
    if (!node.live || !node.sessionId) return undefined;
    const id = node.terminal ?? `session:${node.sessionId}`;
    entries.push([id, anchor?.[0] ?? null, anchor?.[1] ?? null]);
    return id;
  };
  visit(layout);
  return entries;
}
export function localTabEntries(terminals: SharedTerminal[]) {
  const tabs = new Map<string, { name: string; entries: LayoutEntry[] }>();
  for (const terminal of terminals) {
    const tab = tabs.get(terminal.tabId) ?? {
      name: terminal.tabName,
      entries: [],
    };
    tab.entries.push([
      terminal.id,
      terminal.nextTo ?? null,
      terminal.axis ?? null,
    ]);
    tabs.set(terminal.tabId, tab);
  }
  return [...tabs.values()];
}
/** Compares tab names and terminal arrangements; tab order is not synchronized. */
export function layoutSignature(
  tabs: { name: string; entries: LayoutEntry[] }[],
) {
  return JSON.stringify(
    tabs
      .filter((tab) => tab.entries.length > 0)
      .map((tab) => [tab.name, tab.entries] as const)
      .sort((a, b) => (a[1][0][0] < b[1][0][0] ? -1 : 1)),
  );
}
export const hostLayoutSignature = (tabs: HostLayoutTab[]) =>
  layoutSignature(
    tabs.map((tab) => ({
      name: tab.name,
      entries: hostTabEntries(tab.layout),
    })),
  );
