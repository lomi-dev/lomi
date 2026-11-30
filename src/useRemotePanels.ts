import { useEffect, useMemo, useState } from "react";
import {
  REMOTE_COMMIT_TAB,
  REMOTE_DIFF_TAB,
  REMOTE_NEW_CHAT_TAB,
  REMOTE_PREVIEW_TAB,
  remoteChatTabId,
  remoteSideTabs,
} from "./remote-workspace-model";
import type {
  DirectoryWorkspace,
  HostTunnel,
} from "../../remote-web/src/core/tunnel";
import type { WorkspaceContext } from "../../remote-web/src/explorer";
import { remoteChatBackend } from "./ai-chat/remote-chat-backend";
import { deleteDraft } from "./ai-chat/thread-runtime";
import type { CommitTab, DiffTab, ThreadTab } from "./model";
import { basename } from "./model";
import { t } from "./i18n";
import useGit from "./useGit";
import { localBackend } from "./workspace-backend";
import { RemoteWorkspaceBackend } from "./remote-backend";
import { remoteRoot } from "./remote-backend-model";

export interface RemotePanelsSource {
  hostId: string;
  workspaceId: string;
  name: string;
  tunnel: HostTunnel;
  context: WorkspaceContext;
  /** `workspace.capabilities`: files and Git rights. */
  capabilities: readonly string[];
  /** The Host directory entry: chat grants and threads. */
  directory: DirectoryWorkspace | undefined;
  /** Changes after every reconnect: the panel streams are rebuilt. */
  attempt: number;
}

export type RemotePreview = {
  relative: string;
  name: string;
  text: string | null;
  truncated: boolean;
};

/**
 * The workspace backend the local Explorer and Source Control use for a remote
 * workspace (rebuilt after a reconnect), its Git state, the chat backend over the tunnel,
 * and the chat, file preview, diff and commit tabs shown beside the terminals.
 */
export function useRemotePanels(
  source: RemotePanelsSource | undefined,
  terminalTabId: string | undefined,
) {
  const hostId = source?.hostId;
  const workspaceId = source?.workspaceId;
  const tunnel = source?.tunnel;
  const attempt = source?.attempt ?? 0;
  const hasContext = !!source?.context;
  const contextKey = source
    ? [
        source.context.runtimeId,
        source.context.runtimeGeneration,
        source.context.hostAccessEpoch,
        source.context.grantRevision,
        source.context.workspaceEpoch,
      ].join(":")
    : "";
  const contextRef = useLatest(source?.context);
  const key = hostId && workspaceId ? `${hostId}:${workspaceId}` : "";
  const capsKey = [...(source?.capabilities ?? [])].sort().join(",");
  const chatCapsKey = [...(source?.directory?.capabilities ?? [])]
    .sort()
    .join(",");
  const chatCaps = useMemo(
    () => new Set(chatCapsKey ? chatCapsKey.split(",") : []),
    [chatCapsKey],
  );
  const root = source ? remoteRoot(source.name) : "";

  const [backend, setBackend] = useState<RemoteWorkspaceBackend>();
  const [preview, setPreview] = useState<RemotePreview>();
  const [diff, setDiff] = useState<Omit<DiffTab, "type" | "id">>();
  const [commit, setCommit] = useState<Omit<CommitTab, "type" | "id">>();
  const [active, setActive] = useState<string>();
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [created, setCreated] = useState<string>();
  const [newChat, setNewChat] = useState(false);

  // Another workspace starts with no panel state.
  useEffect(
    () => () => {
      setActive(undefined);
      deleteDraft(REMOTE_NEW_CHAT_TAB);
      setClosed(new Set());
      setCreated(undefined);
      setNewChat(false);
      setPreview(undefined);
      setDiff(undefined);
      setCommit(undefined);
    },
    [key],
  );
  // A terminal tab chosen by the shell (new, split, shortcut) replaces the shown side tab.
  useEffect(() => setActive(undefined), [terminalTabId]);

  useEffect(() => {
    if (!hasContext || !tunnel || !workspaceId) return;
    const instance = new RemoteWorkspaceBackend(
      tunnel,
      workspaceId,
      () => contextRef.current!,
      root,
      new Set(capsKey.split(",")),
    );
    setBackend(instance);
    return () => {
      instance.dispose();
      setBackend(undefined);
    };
  }, [
    hasContext,
    contextKey,
    attempt,
    tunnel,
    workspaceId,
    root,
    capsKey,
    contextRef,
  ]);
  // Source Control is offered only for a workspace with a Git repository, as locally.
  const canReadGit = capsKey.split(",").includes("git.read");
  const git = useGit(
    backend && canReadGit ? root : "",
    backend ?? localBackend,
  );

  // Thread views of a remote workspace outlive reconnects: one backend per workspace.
  const chatBackend = useMemo(
    () =>
      hostId && workspaceId
        ? remoteChatBackend(hostId, workspaceId)
        : undefined,
    [hostId, workspaceId],
  );
  // Read by the pane while it renders (permission modes), so kept current here.
  if (chatBackend) {
    chatBackend.grants = chatCaps;
    chatBackend.root = root;
  }
  useEffect(() => {
    if (!chatBackend || !hasContext || !tunnel) return;
    chatBackend.connect(tunnel);
    return () => chatBackend.disconnect(tunnel);
  }, [chatBackend, hasContext, attempt, tunnel]);

  const canReadChat = chatCaps.has("chat.read");
  const tabs = remoteSideTabs(
    canReadChat ? (source?.directory?.chats ?? []) : [],
    closed,
    {
      created: canReadChat ? created : undefined,
      newChat: newChat && canReadChat,
      preview: preview?.name,
      diff,
      commit,
    },
  );
  const shown = tabs.find((tab) => tab.id === active);

  const openThread = (threadId: string) => {
    setCreated(threadId);
    setClosed((previous) => {
      const next = new Set(previous);
      next.delete(threadId);
      return next;
    });
    setActive(remoteChatTabId(threadId));
  };
  const startChat = () => {
    if (!canReadChat || !chatCaps.has("chat.send")) return;
    setNewChat(true);
    setActive(REMOTE_NEW_CHAT_TAB);
  };

  const close = (id: string) => {
    if (active === id) setActive(undefined);
    if (tabs.some((tab) => tab.id === id && tab.type === "thread"))
      deleteDraft(id);
    if (id === REMOTE_PREVIEW_TAB) setPreview(undefined);
    else if (id === REMOTE_DIFF_TAB) setDiff(undefined);
    else if (id === REMOTE_COMMIT_TAB) setCommit(undefined);
    else if (id === REMOTE_NEW_CHAT_TAB) setNewChat(false);
    else {
      const tab = tabs.find((candidate) => candidate.id === id);
      if (tab?.type === "thread" && tab.threadId)
        setClosed((previous) => new Set(previous).add(tab.threadId!));
    }
  };

  return {
    tabs,
    /** The side tab shown instead of the terminals, if any. */
    active: shown,
    isSideTab: (id: string) => tabs.some((tab) => tab.id === id),
    select: setActive,
    close,
    canChat: canReadChat && chatCaps.has("chat.send"),
    newChat: startChat,
    /**
     * The thread pane of a remote chat tab moved: a created or reopened thread gets its
     * own tab, a cleared one the new-chat tab. Titles follow the Host directory.
     */
    changeThread(tabId: string, change: Partial<Pick<ThreadTab, "threadId">>) {
      if (change.threadId === undefined) return;
      if (change.threadId === null) return startChat();
      if (tabId === REMOTE_NEW_CHAT_TAB) setNewChat(false);
      openThread(change.threadId);
    },
    chatBackend,
    backend,
    root,
    git,
    preview,
    /** Shows a workspace file in the read-only preview tab. */
    async openFile(relative: string) {
      if (!backend) return;
      const result = await backend.preview(relative);
      setPreview({ relative, ...result });
      setActive(REMOTE_PREVIEW_TAB);
    },
    openDiff(repositoryRoot: string, relative: string, staged: boolean) {
      const title = `${basename(relative)} · ${staged ? t("Staged changes") : t("Changes")}`;
      // Data titles: the tab bar shows `customTitle` as is.
      setDiff({
        root: repositoryRoot,
        relative,
        staged,
        title,
        customTitle: title,
      });
      setActive(REMOTE_DIFF_TAB);
    },
    openCommit(repositoryRoot: string, id: string, title: string) {
      setCommit({
        root: repositoryRoot,
        commit: id,
        title,
        customTitle: title,
      });
      setActive(REMOTE_COMMIT_TAB);
    },
    hasGit: git.repositories.length > 0,
  };
}

function useLatest<T>(value: T) {
  const [ref] = useState(() => ({ current: value }));
  ref.current = value;
  return ref;
}
