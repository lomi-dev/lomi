import { useEffect, useState } from "react";
import {
  REMOTE_COMMIT_TAB,
  REMOTE_DIFF_TAB,
  REMOTE_NEW_CHAT_TAB,
  REMOTE_PREVIEW_TAB,
  remoteChatTabId,
  remoteSideTabs,
} from "./remote-workspace-model";
import {
  TunnelWorkspaceChannel,
  type DirectoryWorkspace,
  type HostTunnel,
} from "../../remote-web/src/core/tunnel";
import type { WorkspaceContext } from "../../remote-web/src/explorer";
import {
  acquireChatModel,
  type ChatModel,
} from "../../remote-web/src/chat-model";
import type { CommitTab, DiffTab } from "./model";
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
 * workspace (rebuilt after a reconnect), its Git state, the chat over the tunnel, and
 * the chat, file preview, diff and commit tabs shown beside the terminals.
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
  const chatCaps = new Set(source?.directory?.capabilities ?? []);
  const root = source ? remoteRoot(source.name) : "";

  const [backend, setBackend] = useState<RemoteWorkspaceBackend>();
  const [preview, setPreview] = useState<RemotePreview>();
  const [diff, setDiff] = useState<Omit<DiffTab, "type" | "id">>();
  const [commit, setCommit] = useState<Omit<CommitTab, "type" | "id">>();
  const [chatOpened, setChatOpened] = useState(false);
  const [chat, setChat] = useState<ChatModel>();
  const [active, setActive] = useState<string>();
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [created, setCreated] = useState<string>();
  const [newChat, setNewChat] = useState(false);

  // Another workspace starts with no panel state.
  useEffect(
    () => () => {
      setChatOpened(false);
      setActive(undefined);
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

  useEffect(() => {
    if (!chatOpened || !hasContext || !tunnel || !workspaceId) return;
    const channel = new TunnelWorkspaceChannel(tunnel, workspaceId);
    const handle = acquireChatModel(`tunnel:${hostId}:${workspaceId}`);
    handle.model.attach(channel);
    setChat(handle.model);
    return () => {
      handle.model.detach(channel);
      handle.release();
      void channel.close();
      setChat(undefined);
    };
  }, [chatOpened, hasContext, attempt, hostId, tunnel, workspaceId]);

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
  const activeThread = shown?.type === "thread" ? shown.threadId : null;
  useEffect(() => {
    if (chat && activeThread) void chat.select(activeThread);
  }, [chat, activeThread]);

  const close = (id: string) => {
    if (active === id) setActive(undefined);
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
    select(id: string | undefined) {
      setActive(id);
      if (id && tabs.find((tab) => tab.id === id)?.type === "thread")
        setChatOpened(true);
    },
    close,
    canChat: canReadChat && chatCaps.has("chat.send"),
    newChat() {
      if (!canReadChat || !chatCaps.has("chat.send")) return;
      setNewChat(true);
      setChatOpened(true);
      setActive(REMOTE_NEW_CHAT_TAB);
    },
    chatCreated(threadId: string) {
      setNewChat(false);
      setCreated(threadId);
      setClosed((previous) => {
        const next = new Set(previous);
        next.delete(threadId);
        return next;
      });
      setActive(remoteChatTabId(threadId));
    },
    chat,
    chatCaps,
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
