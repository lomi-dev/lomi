import type {
  CommitTab,
  DiffTab,
  FileTab,
  LayoutPane,
  Layout,
  Split,
  Tab,
  TerminalTab,
  ThreadTab,
  Workspace,
} from "./model.ts";
import { msg } from "./i18n.ts";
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

export const REMOTE_NEW_CHAT_TAB = "remote-chat:new";
export const REMOTE_PREVIEW_TAB = "remote-file-preview";
export const REMOTE_DIFF_TAB = "remote-git-diff";
export const REMOTE_COMMIT_TAB = "remote-git-commit";
export const remoteChatTabId = (threadId: string) => `remote-chat:${threadId}`;

/** A chat tab of the Host (`chat.tabs.list`). */
export type HostChatTab = { tabId: string; threadId: string | null };
/** The one place mapping Host chat tabs to UI tab ids: a bound tab is named by its thread
 * (the id survives its first send), a new one by its Host tab id. */
export const remoteHostChatTabId = (tab: HostChatTab) =>
  tab.threadId
    ? remoteChatTabId(tab.threadId)
    : `${REMOTE_NEW_CHAT_TAB}:${tab.tabId}`;
export const hostChatTabFor = (tabs: readonly HostChatTab[], id: string) =>
  tabs.find((tab) => remoteHostChatTabId(tab) === id);
/** The thread tabs of the Host's chat tabs, in Host order, titled from the directory. */
export function remoteHostChatTabs(
  tabs: readonly HostChatTab[],
  chats: ReadonlyArray<{ threadId: string; title: string }>,
): ThreadTab[] {
  return tabs.map((tab) => {
    const title = chats.find((chat) => chat.threadId === tab.threadId)?.title;
    return {
      type: "thread",
      id: remoteHostChatTabId(tab),
      title: msg("New chat"),
      ...(title ? { customTitle: title } : {}),
      threadId: tab.threadId,
    };
  });
}

/**
 * The tabs a remote workspace shows beside its terminals: the Host's chat threads (minus
 * the ones closed on this device, plus one just created that the directory has not
 * reported yet), the new-chat form, the read-only file preview and the last opened Git
 * diff and commit. Never persisted.
 */
export function remoteSideTabs(
  chats: ReadonlyArray<{ threadId: string; title: string }>,
  closed: ReadonlySet<string>,
  extra: {
    created?: string;
    newChat?: boolean;
    preview?: string;
    diff?: Omit<DiffTab, "type" | "id">;
    commit?: Omit<CommitTab, "type" | "id">;
  },
): Array<ThreadTab | FileTab | DiffTab | CommitTab> {
  const threads = chats.filter((chat) => !closed.has(chat.threadId));
  if (
    extra.created &&
    !closed.has(extra.created) &&
    !threads.some((chat) => chat.threadId === extra.created)
  )
    threads.push({ threadId: extra.created, title: "" });
  const tabs: Array<ThreadTab | FileTab | DiffTab | CommitTab> = threads.map(
    (chat) => ({
      type: "thread",
      id: remoteChatTabId(chat.threadId),
      title: msg("New chat"),
      // Host titles are data, never translation keys.
      ...(chat.title ? { customTitle: chat.title } : {}),
      threadId: chat.threadId,
    }),
  );
  if (extra.newChat)
    tabs.push({
      type: "thread",
      id: REMOTE_NEW_CHAT_TAB,
      title: msg("New chat"),
      threadId: null,
    });
  if (extra.preview)
    tabs.push({
      type: "file",
      id: REMOTE_PREVIEW_TAB,
      title: extra.preview,
      customTitle: extra.preview,
      root: "",
      relative: extra.preview,
    });
  if (extra.diff)
    tabs.push({ ...extra.diff, type: "diff", id: REMOTE_DIFF_TAB });
  if (extra.commit)
    tabs.push({ ...extra.commit, type: "commit", id: REMOTE_COMMIT_TAB });
  return tabs;
}

/** One entry of the Workspaces list for the open remote workspace. */
export interface RemoteOpenItem {
  item: Tab | LayoutPane;
  ownerTab: Tab;
  terminalIndex?: number;
  active: boolean;
  /** Only the tab can be renamed on the Host: true for a tab with a single pane. */
  renamable: boolean;
  /** The Host reports a chat turn running (directory `Generating`). */
  generating: boolean;
}

/**
 * The flat list of open panels of the remote workspace shown: every terminal pane, then the
 * chat, preview, diff and commit side tabs. `activeSideId` is the side tab shown instead of
 * the terminals, if any.
 */
export function remoteOpenItems(
  workspace: Workspace | undefined,
  sideTabs: readonly Tab[],
  activeSideId: string | undefined,
  chats: ReadonlyArray<{ threadId: string; state: string }>,
): RemoteOpenItem[] {
  let terminalIndex = 0;
  const items: RemoteOpenItem[] = [];
  for (const tab of workspace?.tabs ?? []) {
    if (tab.type !== "terminal") continue;
    const panes = layoutPanes(tab.layout);
    for (const pane of panes)
      items.push({
        item: pane,
        ownerTab: tab,
        terminalIndex: terminalIndex++,
        active:
          !activeSideId &&
          tab.id === workspace?.activeTabId &&
          tab.activePaneId === pane.id,
        renamable: panes.length === 1,
        generating: false,
      });
  }
  for (const tab of sideTabs)
    items.push({
      item: tab,
      ownerTab: tab,
      active: tab.id === activeSideId,
      renamable: false,
      generating:
        tab.type === "thread" &&
        chats.some(
          (chat) =>
            chat.threadId === tab.threadId && chat.state === "Generating",
        ),
    });
  return items;
}
