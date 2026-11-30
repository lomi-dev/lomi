import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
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
import { rpcParams } from "../../remote-web/src/core/workbench-actions";
import {
  createExplorerPendingStore,
  Explorer,
  type ExplorerState,
  type WorkspaceContext,
} from "../../remote-web/src/explorer";
import { RemoteExplorerTransport } from "../../remote-web/src/remote-explorer-transport";
import {
  acquireChatModel,
  type ChatModel,
} from "../../remote-web/src/chat-model";
import type { RemoteGitCall } from "../../remote-web/src/RemoteGitPanel";

export interface RemotePanelsSource {
  hostId: string;
  workspaceId: string;
  tunnel: HostTunnel;
  context: WorkspaceContext;
  /** `workspace.capabilities`: files and Git rights. */
  capabilities: readonly string[];
  /** The Host directory entry: chat grants and threads. */
  directory: DirectoryWorkspace | undefined;
  /** Changes after every reconnect: the panel streams are rebuilt. */
  attempt: number;
}

const noSubscribe = () => () => {};
const noState = () => undefined;

/**
 * Explorer, Source Control and chat of a remote workspace over its tunnel, as Remote Web
 * runs them (one workspace channel per panel, opened on first use, rebuilt after a
 * reconnect), plus the chat and preview tabs shown beside the terminals.
 */
export function useRemotePanels(
  source: RemotePanelsSource | undefined,
  filesShown: boolean,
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
  const caps = new Set(source?.capabilities ?? []);
  const chatCaps = new Set(source?.directory?.capabilities ?? []);

  const [filesOpened, setFilesOpened] = useState(false);
  const [explorer, setExplorer] = useState<Explorer>();
  const [chatOpened, setChatOpened] = useState(false);
  const [chat, setChat] = useState<ChatModel>();
  const [active, setActive] = useState<string>();
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [created, setCreated] = useState<string>();
  const [newChat, setNewChat] = useState(false);
  const [repositories, setRepositories] = useState(0);
  const [gitChannel, setGitChannel] = useState<TunnelWorkspaceChannel>();
  const [filesRetry, setFilesRetry] = useState(0);

  // Another workspace starts with no panel state.
  useEffect(
    () => () => {
      setFilesOpened(false);
      setChatOpened(false);
      setActive(undefined);
      setClosed(new Set());
      setCreated(undefined);
      setNewChat(false);
      setRepositories(0);
    },
    [key],
  );
  useEffect(() => {
    if (filesShown && key) setFilesOpened(true);
  }, [filesShown, key]);
  // A terminal tab chosen by the shell (new, split, shortcut) replaces the shown side tab.
  useEffect(() => setActive(undefined), [terminalTabId]);

  useEffect(() => {
    if (!filesOpened || !hasContext || !tunnel || !workspaceId) return;
    const channel = new TunnelWorkspaceChannel(tunnel, workspaceId);
    const instance = new Explorer(
      new RemoteExplorerTransport(channel, contextRef.current!),
      () => contextRef.current!,
      () => crypto.randomUUID(),
      createExplorerPendingStore(`tunnel:${hostId}:${workspaceId}`),
    );
    setExplorer(instance);
    void instance.open(workspaceId);
    return () => {
      instance.dispose();
      void channel.close();
      setExplorer(undefined);
    };
  }, [
    filesOpened,
    hasContext,
    contextKey,
    attempt,
    filesRetry,
    hostId,
    tunnel,
    workspaceId,
    contextRef,
  ]);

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

  // Source Control is offered only for a workspace with a Git repository, as locally.
  const canReadGit = caps.has("git.read");
  useEffect(() => {
    if (!canReadGit || !hasContext || !tunnel || !workspaceId) {
      setRepositories(0);
      return;
    }
    let current = true;
    const channel = new TunnelWorkspaceChannel(tunnel, workspaceId);
    setGitChannel(channel);
    void channel
      .call({
        method: "git.repositories",
        params: { context: contextRef.current },
      } as never)
      .then((raw) => {
        if (current)
          setRepositories(
            (
              rpcParams(raw, "git.repositories") as {
                repositories: unknown[];
              }
            ).repositories.length,
          );
      })
      .catch(() => {
        if (current) setRepositories(0);
      });
    return () => {
      current = false;
      void channel.close();
      setGitChannel(undefined);
    };
  }, [
    canReadGit,
    hasContext,
    contextKey,
    attempt,
    tunnel,
    workspaceId,
    contextRef,
  ]);
  const invokeGit = useMemo(
    () =>
      gitChannel
        ? (call: RemoteGitCall, timeoutMs?: number) =>
            gitChannel.call(call as never, timeoutMs)
        : undefined,
    [gitChannel],
  );

  const preview = useSyncExternalStore<ExplorerState["preview"] | undefined>(
    explorer?.subscribe ?? noSubscribe,
    explorer ? () => explorer.getSnapshot().preview : noState,
  );
  // Each file opened from the Explorer comes to the front in the preview tab.
  useEffect(() => {
    if (preview) setActive(REMOTE_PREVIEW_TAB);
  }, [preview]);

  const canReadChat = chatCaps.has("chat.read");
  const tabs = remoteSideTabs(
    canReadChat ? (source?.directory?.chats ?? []) : [],
    closed,
    {
      created: canReadChat ? created : undefined,
      newChat: newChat && canReadChat,
      preview: preview?.entry.displayName,
    },
  );
  const shown = tabs.find((tab) => tab.id === active);
  const activeThread = shown?.type === "thread" ? shown.threadId : null;
  useEffect(() => {
    if (chat && activeThread) void chat.select(activeThread);
  }, [chat, activeThread]);

  const close = (id: string) => {
    if (active === id) setActive(undefined);
    if (id === REMOTE_PREVIEW_TAB) explorer?.closePreview();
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
      if (id && id !== REMOTE_PREVIEW_TAB) setChatOpened(true);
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
    explorer,
    preview,
    canWriteFiles: caps.has("files.write"),
    canReadFiles: caps.has("files.read"),
    reconnectFiles: () => setFilesRetry((value) => value + 1),
    hasGit: canReadGit && repositories > 0,
    git:
      invokeGit && source
        ? {
            context: source.context,
            invoke: invokeGit,
            canWrite: caps.has("git.write"),
            canNetwork: caps.has("git.network"),
            scope: `tunnel:${hostId}:${workspaceId}`,
          }
        : undefined,
  };
}

function useLatest<T>(value: T) {
  const [ref] = useState(() => ({ current: value }));
  ref.current = value;
  return ref;
}
