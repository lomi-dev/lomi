import { useEffect, useMemo, useRef, useState } from "react";
import {
  REMOTE_COMMIT_TAB,
  REMOTE_DIFF_TAB,
  REMOTE_NEW_CHAT_TAB,
  REMOTE_PREVIEW_TAB,
  hostChatTabFor,
  remoteChatTabId,
  remoteHostChatTabId,
  remoteHostChatTabs,
  remoteSideTabs,
  type HostChatTab,
} from "./remote-workspace-model";
import type {
  DirectoryWorkspace,
  HostTunnel,
} from "../../remote-web/src/core/tunnel";
import type { WorkspaceContext } from "../../remote-web/src/explorer";
import {
  chatTabsUnsupported,
  remoteChatBackend,
} from "./ai-chat/remote-chat-backend";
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
  // The Host's chat tabs (undefined until read) and whether this Host keeps none.
  const [hostChats, setHostChats] = useState<HostChatTab[]>();
  const [noHostChats, setNoHostChats] = useState(false);
  // Counts own mutations: a poll that started before one must not overwrite its result.
  const hostChatEpoch = useRef(0);

  // Another workspace starts with no panel state.
  useEffect(
    () => () => {
      setActive(undefined);
      deleteDraft(REMOTE_NEW_CHAT_TAB);
      setClosed(new Set());
      setCreated(undefined);
      setNewChat(false);
      setHostChats(undefined);
      setNoHostChats(false);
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
  // Chat tabs follow the Host's list (shared with its other devices) when it keeps one.
  const hostMode = canReadChat && !noHostChats && !!hostChats;
  useEffect(() => {
    if (!chatBackend || !hasContext || !tunnel || !canReadChat || noHostChats)
      return;
    let alive = true;
    const poll = async () => {
      const epoch = hostChatEpoch.current;
      try {
        const list = await chatBackend.chatTabs("chat.tabs.list");
        if (alive && epoch === hostChatEpoch.current) setHostChats(list);
      } catch (cause) {
        if (alive && chatTabsUnsupported(cause)) setNoHostChats(true);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [chatBackend, hasContext, attempt, tunnel, canReadChat, noHostChats]);
  /** Sends one tab change; the Host's answer (or, after a failure, the next poll) is the truth. */
  const mutateChatTabs = async (
    method: "chat.tab.open" | "chat.tab.bind" | "chat.tab.close",
    params: { tabId: string; threadId?: string },
    optimistic: (tabs: HostChatTab[]) => HostChatTab[],
  ) => {
    if (!chatBackend) return;
    hostChatEpoch.current++;
    setHostChats((previous) => optimistic(previous ?? []));
    try {
      const list = await chatBackend.chatTabs(method, params);
      hostChatEpoch.current++;
      setHostChats(list);
    } catch {
      hostChatEpoch.current++;
    }
  };
  const tabs = [
    ...(hostMode
      ? remoteHostChatTabs(hostChats, source?.directory?.chats ?? [])
      : []),
    ...remoteSideTabs(
      !hostMode && canReadChat ? (source?.directory?.chats ?? []) : [],
      closed,
      {
        created: !hostMode && canReadChat ? created : undefined,
        newChat: !hostMode && newChat && canReadChat,
        preview: preview?.name,
        diff,
        commit,
      },
    ),
  ];
  const shown = tabs.find((tab) => tab.id === active);

  const openThread = (threadId: string) => {
    if (hostMode) {
      const existing = hostChats.find((tab) => tab.threadId === threadId);
      if (!existing)
        void mutateChatTabs(
          "chat.tab.open",
          { tabId: crypto.randomUUID(), threadId },
          (list) => list,
        );
      setActive(remoteChatTabId(threadId));
      return;
    }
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
    if (hostMode) {
      const tab = { tabId: crypto.randomUUID(), threadId: null };
      void mutateChatTabs("chat.tab.open", { tabId: tab.tabId }, (list) => [
        ...list,
        tab,
      ]);
      setActive(remoteHostChatTabId(tab));
      return;
    }
    setNewChat(true);
    setActive(REMOTE_NEW_CHAT_TAB);
  };

  const close = (id: string) => {
    if (active === id) setActive(undefined);
    if (tabs.some((tab) => tab.id === id && tab.type === "thread"))
      deleteDraft(id);
    const hostTab = hostMode ? hostChatTabFor(hostChats, id) : undefined;
    if (hostTab)
      void mutateChatTabs("chat.tab.close", { tabId: hostTab.tabId }, (list) =>
        list.filter((tab) => tab.tabId !== hostTab.tabId),
      );
    else if (id === REMOTE_PREVIEW_TAB) setPreview(undefined);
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
      const threadId = change.threadId;
      const own = hostMode ? hostChatTabFor(hostChats, tabId) : undefined;
      if (own && !own.threadId) {
        // First send: the tab keeps its place and takes the thread's id.
        void mutateChatTabs(
          "chat.tab.bind",
          { tabId: own.tabId, threadId },
          (list) =>
            list.map((tab) => (tab === own ? { ...tab, threadId } : tab)),
        );
        setActive(remoteChatTabId(threadId));
        return;
      }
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
