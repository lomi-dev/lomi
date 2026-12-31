import { newThreadTab, updateThread } from "./model";
import MicStatusButton from "./stt/MicStatusButton";
import { dictationShortcut } from "./stt/stt-shortcut";
import type { DictationTarget } from "./stt/stt-runtime";
import {
  pruneChatUsage,
  remoteChatClis,
  subscribeChatUsage,
} from "./chat-usage";
import { useHostAgentUsage } from "./RemoteAgentUsage";
import { workMode } from "./onboarding-state";
import {
  tabTerminals,
  useRemoteWorkspaces,
  type HostChatTabChange,
} from "./remote-workspaces";
import { canShareRemotely } from "./auth/model";
import { useAuthState } from "./auth/useAuthState";
import { remoteAuthSessionKey } from "./desktop-remote-account";
import { getCoreClient } from "./remote-core-instance";
import { remoteRows } from "./remote-workspace-rows";
import { useRemoteNames } from "./useRemoteNames";
import { hostLabel } from "./remote-core-native";
import { tunnelFor } from "../../remote-web/src/core/tunnel";
import { rpcParams } from "../../remote-web/src/core/workbench-actions";
import { remoteOpenItems, type RemoteOpenItem } from "./remote-workspace-model";
import { useRemoteWorkspace } from "./useRemoteWorkspace";
import { useRemotePanels } from "./useRemotePanels";
import { ChatBackendProvider } from "./ai-chat/chat-backend";
import {
  acknowledgeSharedWorkspaceStream,
  hostTabEntries,
  importSharedWorkspace,
  mergeSharedHostWorkspace,
  saveSharedHostTerminalAlias,
  sharedHostChannel,
  sharedHostAliasesUpdatedEvent,
  sharedHostMoveMatches,
  sharedHostOperationId,
  sharedHostPaneLocation,
  sharedHostRpc,
  sharedHostTerminalAliases,
  sharedHostWorkspaceBindings,
  sharedWorkspaceState,
  stageSharedHostCreate,
  validateSharedWorkspaceFrame,
} from "./shared-host";
import { WorkspaceStreamAssembler } from "@lomi/terminal-renderer-experimental/workspace-stream";
import type {
  SharedHostEvent,
  SharedHostTerminalAlias,
  SharedHostWorkspaceState,
  HostLayoutNode,
  HostLayoutTab,
} from "./shared-host";
import { useAgentControlBridge } from "./agent-control";
import AgentControlStartup from "./AgentControlStartup";
import { RemoteApprovalOverlay, RemoteMessageToasts } from "./DevicePairing";
import { ToastViewport } from "./toasts";
import { useAgentGitApproval } from "./AgentGitApproval";
import { builtinViews } from "./plugins/builtins";
import { listen } from "@tauri-apps/api/event";
import PluginPanel from "./plugins/PluginPanel";
import { useThemes } from "./ThemeProvider";
import { t, tp, useT } from "./i18n";
import { pluginHost, HostContext } from "./plugins/runtime";
import { setPluginCloseHandler } from "./plugins/PluginsProvider";
import { pluginPanels, updatePluginPanel, newId } from "./model";
import Select from "./Select";
import {
  configureAndroid,
  reportAndroidError,
  receiveAndroidOpen,
  retainAndroid,
  stopLastAndroidViews,
  type OpenIntent,
} from "./android/service";
import { newAndroidTab, androidTabs, updateAndroid } from "./model";
import { flushSync } from "react-dom";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { Folder, GitBranch, Layers, Terminal } from "./icons";
import TitlebarAccount from "./auth/TitlebarAccount";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  api,
  errorMessage,
  getInfo,
  loadSession,
  macOS,
  native,
  saveSession,
  waitForSessionSaves,
  windows,
} from "./api";
import { detectCliProviders } from "./ai-chat/providers";
import { deleteDraft } from "./ai-chat/thread-runtime";
import useGit from "./useGit";
import { SourceControlState } from "./source-control-state";
import {
  active,
  activePanel,
  browserTabs,
  newBrowserTab,
  updateBrowser,
  addWorkspace,
  filesInTab,
  fileTabs,
  isPanelTab,
  layoutPanes,
  updateFilePosition,
  updateFilePreviewView,
  updateFilePreviewRatio,
  basename,
  canSplitPane,
  mapLayout,
  mergeTabs,
  moveTab,
  movePane,
  movePaneToTab,
  moveSidebar,
  toggleSidebar,
  newPane,
  newProject,
  newTab,
  newFileTab,
  openCommitTab,
  openDiffTab,
  openFileTab,
  panes,
  removePane,
  removeTabs,
  removeWorkspace,
  resizeSplit,
  restoreSession,
  splitPane,
  tabsToClose,
  tabTitle,
  updateDirectories,
  renameTabItem,
  updateTab,
  updateFile,
  updateWorkspace,
} from "./model";
import type {
  AppInfo,
  Layout,
  Pane,
  ThreadTab,
  Session,
  Project,
  ShellProfile,
  SidebarPanel,
  Split,
  TabCloseAction,
  TabDropSide,
  TerminalTab,
  Workspace,
} from "./model";
import {
  closeTerminals,
  configureTerminals,
  configureTerminalRenderer,
  observeTerminalContexts,
  isAgentTerminal,
  runningTerminal,
  stageAttachedTerminal,
  terminalFor,
} from "./terminal-runtime";
import type { TerminalContext } from "./terminal-runtime";
import { dropPaths, nativePositionToClient, terminalAt } from "./file-drag";
import { Modal, WindowControls } from "./ui";
import {
  registerNotificationAction,
  reportAppNotification,
} from "./app-notifications";
import { useAgentUsage } from "./AgentUsage";
import Explorer from "./Explorer";
import HostWorkspacePanels, { TunnelFilePreview } from "./HostWorkspacePanels";
import { BackendProvider } from "./workspace-backend";
import ProjectSwitcher from "./ProjectSwitcher";
import SourceControl from "./SourceControl";
import Sidebar from "./Sidebar";
import SidebarToggle from "./SidebarToggle";
import Workspaces from "./Workspaces";
import Welcome from "./Welcome";
import OpenProjectDialog, { type SourceKind } from "./project-sources";
import { configureBrowsers, retainBrowsers } from "./browser-runtime";
import SplitView from "./SplitView";
import { usePaneMotion } from "./pane-motion";
import { usePointerFocus } from "./usePointerFocus";
import { usePanelReveal, type PanelRevealRequest } from "./usePanelReveal";
import { useWindowZoom, changeWindowZoom } from "./useWindowZoom";
import { openExternalFile, type ResolvedExternalFile } from "./external-files";
import { useExternalFiles } from "./useExternalFiles";
import TabBar from "./TabBar";
import { useThreadStatus } from "./thread-status";
import SettingsDialog from "./SettingsDialog";
import { useSettingsTab } from "./useSettingsTab";
import FileEditorStatus from "./FileEditorStatus";
import { useKeybindings } from "./KeybindingsProvider";
import { useTerminalPreferences } from "./TerminalPreferencesProvider";
import { useTerminalTitleReveal } from "./useTerminalTitleReveal";
import { defaultTerminalProfile } from "./terminal-preferences";
import type { ActionId } from "./keybindings";
import CommandPicker from "./plugins/CommandPicker";
import { PluginFills, Slot, SlotProvider } from "./plugins/Slots";
import { commandAvailable } from "./plugins/host";
import {
  actionForEvent,
  isTextInput,
  isZoomAction,
  shortcutTitle,
} from "./keybindings";
import {
  captureEditorPositions,
  editorRevision,
  loadedEditor,
  openEditorDocument,
  pauseEditorFileOperations,
  relocateEditorFiles,
  retainEditorTabs,
  setEditorFileOpener,
  subscribeEditors,
  subscribeEditorSaves,
} from "./editor-service";
import { useCloseGuard } from "./CloseGuard";
import { useUpdater } from "./Updater";
import {
  prepareApplicationClose,
  type ReleaseClosePreparation,
} from "./application-close";
import { useCliIntegrations } from "./CliIntegrations";
import { useAgentNotifications } from "./AgentNotifications";

import { useCliUpdates } from "./CliUpdates";
import { loadInstalledAgentClis } from "./installed-agent-clis";
import {
  absoluteFilePath,
  applyFileChange,
  containsPath,
  fileChangeAliases,
} from "./explorer-model";
import type { FileChange, FileOperation } from "./explorer-model";
import type { SearchMatch } from "./ProjectSearch";
import "@xterm/xterm/css/xterm.css";

type Dialog =
  | {
      type: "name";
      title: string;
      initial: string;
      submit: (name: string) => void;
    }
  | { type: "confirm"; title: string; text: string; submit: () => void }
  | {
      type: "environment";
      title: string;
      profiles: ShellProfile[];
      selected: string;
      submit: (profileId: string) => void;
    }
  | { type: "preview"; title: string; content: string };
let bootstrap:
  Promise<{ info: AppInfo; saved: unknown; restoreError: string }> | undefined;
function initialize() {
  return (bootstrap ??= (async () => {
    const info = await getInfo();
    await api("reset_terminals");
    try {
      const saved = await loadSession();
      if (
        saved &&
        typeof saved === "object" &&
        "version" in saved &&
        saved.version !== 1 &&
        saved.version !== 2 &&
        saved.version !== 3 &&
        saved.version !== 4 &&
        saved.version !== 5 &&
        saved.version !== 6
      ) {
        throw new Error(
          t(
            "This session was saved in an unsupported format. The saved file has been left intact.",
          ),
        );
      }
      if (saved) restoreSession(saved, info);
      return { info, saved, restoreError: "" };
    } catch (error) {
      return { info, saved: null, restoreError: errorMessage(error) };
    }
  })());
}

const SettingsPanel = lazy(() => import("./SettingsPanel"));
/** Remote panes render through `TerminalPane`, which needs a profile; the Host picks the real shell. */
const REMOTE_PROFILE: ShellProfile = {
  id: "remote",
  name: "Remote",
  kind: "remote",
  program: "",
  distro: null,
  home: "",
};

export default function Workbench() {
  useT();
  const settings = useSettingsTab();
  const [sourceControlState] = useState(() => new SourceControlState());
  const closeGuard = useCloseGuard();
  const gitApproval = useAgentGitApproval();
  const theme = useThemes();
  useSyncExternalStore(subscribeEditors, editorRevision);
  const fileOpenRequest = useRef(0);
  const fileOperationBusy = useRef(false);
  const preferences = useKeybindings();
  const [commandPicker, setCommandPicker] = useState(false);
  const [docking, setDocking] = useState<{
    mode: "movePanel" | "dockTab";
    target: string;
    side: TabDropSide;
  } | null>(null);
  const executeBuiltin = useRef<(id: ActionId) => void>(() => {});
  const terminalPreferences = useTerminalPreferences();
  const revealTerminalTitles = useTerminalTitleReveal(
    !terminalPreferences.value.alwaysShowTitles,
  );
  const { bindings } = preferences;
  const [info, setInfo] = useState<AppInfo>();
  const workspaceBackend = info?.workspaceBackend ?? "local";
  const sharedHostBackend = native && workspaceBackend === "shared-host";
  const remoteClient = native && info?.remoteClient === true;
  const { state: remoteAuth } = useAuthState();
  const remoteCore = getCoreClient();
  const remoteSignedIn = remoteClient && canShareRemotely(remoteAuth);
  const remoteCoreState = useSyncExternalStore(
    remoteCore.subscribe,
    remoteCore.getState,
  );
  const remoteHosts = remoteCoreState.hosts;
  // The session exchange answers 401 until this device is authorized in Settings → Remote.
  const remoteNeedsAccess =
    remoteSignedIn && remoteCoreState.status === "signed-out";
  const remoteSessionKey = remoteAuthSessionKey(remoteAuth);
  // Idempotent; Rust wipes the directory itself when the account changes.
  useEffect(() => {
    if (remoteSignedIn && remoteSessionKey) void remoteCore.connect();
  }, [remoteCore, remoteSignedIn, remoteSessionKey]);
  // This app's own Host: its shared workspaces are already listed locally, so the Remote list
  // must not show them a second time.
  const [ownHostId, setOwnHostId] = useState<string | null>(null);
  useEffect(() => {
    if (!remoteSignedIn) return;
    void api<string | null>("embedded_host_id")
      .then(setOwnHostId)
      .catch(() => {});
  }, [remoteSignedIn, remoteHosts]);
  const remoteWorkspaceRows = useMemo(
    () =>
      remoteSignedIn
        ? remoteRows(remoteHosts.filter((host) => host.id !== ownHostId))
        : [],
    [remoteSignedIn, remoteHosts, ownHostId],
  );
  useRemoteNames(
    remoteHosts.filter((host) => host.id !== ownHostId),
    remoteSignedIn,
  );
  // This computer's name under local workspaces until the pair reports the edited one (R8).
  const [localDeviceName, setLocalDeviceName] = useState("");
  useEffect(() => {
    if (native)
      void api<string | null>("local_device_name")
        .then((name) => setLocalDeviceName(name ?? ""))
        .catch(() => {});
  }, []);
  // Partner Hosts that let this device reopen one of their recent workspaces (D6).
  const openOnHosts = useMemo(
    () =>
      remoteSignedIn
        ? remoteHosts.flatMap((host) =>
            host.id !== ownHostId &&
            (
              host as { access?: { capabilities: string[] } | null }
            ).access?.capabilities.includes("workspace.open")
              ? [{ hostId: host.id, name: hostLabel(host) }]
              : [],
          )
        : [],
    [remoteSignedIn, remoteHosts, ownHostId],
  );
  const hostCall = async (hostId: string, method: string, params: object) =>
    rpcParams(
      await tunnelFor(
        remoteCore as unknown as Parameters<typeof tunnelFor>[0],
        hostId,
      ).rpc({ method, params } as never),
      method as never,
    );
  const recentOnHost = async (hostId: string) =>
    (
      (await hostCall(hostId, "workspace.recent", {})) as {
        entries: { recentId: string; name: string }[];
      }
    ).entries;
  const openOnHost = (hostId: string, recentId: string) =>
    // The workspace arrives on the directory stream once the partner's app opened it.
    hostCall(hostId, "workspace.open", { recentId }).then(
      () => {},
      (cause) => setError(errorMessage(cause)),
    );
  // Not persisted: remote workspaces live on the account, not in the session.
  const [remoteSelection, setRemoteSelection] = useState<{
    hostId: string;
    workspaceId: string;
  }>();
  // Disconnected (pair removed or access off): say so and leave its workspace (R9).
  const knownHosts = useRef(new Map<string, string>());
  useEffect(() => {
    if (!remoteSignedIn) {
      knownHosts.current.clear();
      return;
    }
    // Only a list the server vouched for can tell that a partner went away.
    if (!["session", "link-ready"].includes(remoteCoreState.status)) return;
    const now = new Map(remoteHosts.map((host) => [host.id, hostLabel(host)]));
    for (const [id, name] of knownHosts.current)
      if (!now.has(id) && id !== ownHostId) {
        void reportAppNotification({
          body: t("Disconnected from {device}", { device: name }),
        });
        setRemoteSelection((selection) =>
          selection?.hostId === id ? undefined : selection,
        );
      }
    knownHosts.current = now;
  }, [remoteSignedIn, remoteHosts, remoteCoreState.status, ownHostId]);
  const remoteSelectedRow = remoteWorkspaceRows.find(
    (row) =>
      row.hostId === remoteSelection?.hostId &&
      row.workspaceId === remoteSelection.workspaceId,
  );
  // Not persisted: the Host's snapshot as tabs and panes, outside the session.
  const remote = useRemoteWorkspace(
    remoteSelectedRow
      ? {
          hostId: remoteSelectedRow.hostId,
          workspaceId: remoteSelectedRow.workspaceId,
          name: remoteSelectedRow.name,
          pinMismatch: remoteSelectedRow.pinMismatch,
        }
      : undefined,
  );
  // Shortcuts read the shown workspace at key time: the remote one while it is selected.
  const remoteShell = useRef<typeof remote | undefined>(undefined);
  remoteShell.current = remoteSelectedRow ? remote : undefined;
  const currentSelection = () => {
    const shown = remoteShell.current;
    if (shown) {
      const workspace = shown.workspace;
      const tab =
        workspace?.tabs.find(
          (candidate) => candidate.id === workspace.activeTabId,
        ) ?? workspace?.tabs[0];
      return workspace && tab ? { workspace, tab } : undefined;
    }
    return currentSession.current && active(currentSession.current);
  };
  // Without `terminal.manage` the Host refuses tab and terminal changes: none are offered.
  const remoteManage = remoteSelectedRow?.manage ?? true;
  const closeRemotePanes = (paneIds: string[]) => {
    if (!paneIds.length || !remoteManage) return;
    setDialog({
      type: "confirm",
      title: t("Close terminal"),
      text: tp(
        paneIds.length,
        "Close this terminal on the Host? Its running process stops.",
        "Close {count} terminals on the Host? Their running processes stop.",
      ),
      submit: () => void remote.actions.close(paneIds),
    });
  };
  const selectRemoteTab = (id: string) => {
    if (remotePanelsShell.current.isSideTab(id))
      remotePanelsShell.current.select(id);
    else {
      remotePanelsShell.current.select(undefined);
      remote.actions.selectTab(id);
    }
  };
  const closeWorkspaceTerminals = (
    ids: string[],
    workspaceIds?: string | Readonly<Record<string, string>>,
  ) => closeTerminals(ids, workspaceIds, workspaceBackend);
  const defaultProfileId = info
    ? defaultTerminalProfile(info, terminalPreferences.value.windowsShell)
    : "";
  const [session, renderSession] = useState<Session>();
  const currentSession = useRef<Session>(undefined);
  const sharedHostView = useRef<
    | {
        workspaceId: string;
        state: SharedHostWorkspaceState;
        aliases: SharedHostTerminalAlias[];
      }
    | undefined
  >(undefined);
  const sharedHostMutation = useRef<string | undefined>(undefined);
  const sharedHostDeferredState = useRef<
    { workspaceId: string; state: SharedHostWorkspaceState } | undefined
  >(undefined);
  const workArea = useRef<HTMLDivElement>(null);
  const terminalLayout = useRef<HTMLDivElement>(null);
  const tabStrip = useRef<HTMLDivElement>(null);
  const terminalStage = useRef<HTMLElement>(null);
  const selected = session ? active(session) : undefined;
  const selectedWorkspaceId = selected?.workspace.id;
  useEffect(() => setRemoteSelection(undefined), [selectedWorkspaceId]);
  const remotePanels = useRemotePanels(
    remoteSelectedRow && remote.tunnel && remote.context
      ? {
          hostId: remoteSelectedRow.hostId,
          workspaceId: remoteSelectedRow.workspaceId,
          name: remoteSelectedRow.name,
          tunnel: remote.tunnel,
          context: remote.context,
          capabilities: remote.capabilities ?? [],
          directory: remote.view.workspaces?.find(
            (candidate) => candidate.id === remoteSelectedRow.workspaceId,
          ),
          attempt: remote.attempt,
        }
      : undefined,
    remote.workspace?.activeTabId,
  );
  const remotePanelsShell = useRef(remotePanels);
  remotePanelsShell.current = remotePanels;
  // Remote chat panes name CLIs that run on the Host; re-read when one registers.
  const [, chatUsageChanged] = useReducer((value: number) => value + 1, 0);
  useEffect(() => subscribeChatUsage(chatUsageChanged), []);
  const remoteUsage = useHostAgentUsage(
    remoteSelectedRow && remote.tunnel && remote.context
      ? {
          tunnel: remote.tunnel,
          workspaceId: remoteSelectedRow.workspaceId,
          context: remote.context,
          hostName: remote.view.hostName,
        }
      : undefined,
    remoteChatClis(new Set(remotePanels.tabs.map((tab) => tab.id))),
  );
  // Read at click time from the latest session so the target is the panel
  // that was active when dictation started.
  const dictationTarget = (): DictationTarget | null => {
    // A remote workspace dictates locally into its shown chat or Host terminal pane.
    if (remoteSelectedRow) {
      const side = remotePanels.active;
      if (side?.type === "thread") return { kind: "thread", id: side.id };
      if (side) return null;
      const tab = remote.workspace?.tabs.find(
        (candidate) => candidate.id === remote.workspace?.activeTabId,
      );
      return tab?.type === "terminal" && tab.activePaneId
        ? { kind: "terminal", id: tab.activePaneId }
        : null;
    }
    const current = currentSelection();
    const panel = current && activePanel(current.tab);
    if (panel?.type === "thread") return { kind: "thread", id: panel.id };
    if (panel?.type === "terminal") return { kind: "terminal", id: panel.id };
    return null;
  };
  const localPanelIds = useMemo(
    () =>
      new Set(
        selected?.tab.type === "terminal"
          ? layoutPanes(selected.tab.layout)
              .filter((pane) => pane.type !== "terminal")
              .map((pane) => pane.id)
          : [],
      ),
    [selected?.tab],
  );
  useEffect(() => {
    if (!session) return;
    const ids = new Set<string>();
    for (const project of session.projects)
      for (const workspace of project.workspaces)
        for (const tab of workspace.tabs) {
          ids.add(tab.id);
          if ("layout" in tab)
            for (const pane of layoutPanes(tab.layout)) ids.add(pane.id);
        }
    pruneChatUsage(ids);
  }, [session]);
  const sharedActiveWorkspaceId = selected?.workspace.id;
  const sharedActiveWorkspaceName = selected?.workspace.name;
  const sharedActiveProject = session?.projects.find((project) =>
    project.workspaces.some(
      (workspace) => workspace.id === sharedActiveWorkspaceId,
    ),
  );
  const sharedActiveProjectPath = sharedActiveProject?.path;
  const [sharedWorkspaceStreamStatus, setSharedWorkspaceStreamStatus] =
    useState<{
      workspaceId: string;
      status: "reconnecting" | "unavailable";
      message?: string;
    }>();
  const projectSelectionRevision = useRef(0);
  const panelRevealRevision = useRef(0);
  const [panelReveal, setPanelReveal] = useState<PanelRevealRequest>();
  usePanelReveal(terminalStage, panelReveal, {
    workspaceId: selected?.workspace.id,
    tabId: selected?.tab.id,
    paneId: selected ? activePanel(selected.tab)?.id : undefined,
    hidden: settings.active,
  });
  const [remoteReveal, setRemoteReveal] = useState<PanelRevealRequest>();
  const remoteShownTab = remote.workspace?.tabs.find(
    (candidate) => candidate.id === remote.workspace?.activeTabId,
  );
  const remoteShownId = remotePanels.active?.id;
  usePanelReveal(terminalStage, remoteReveal, {
    workspaceId: remoteSelectedRow?.workspaceId,
    tabId: remoteShownId ?? remote.workspace?.activeTabId,
    paneId:
      remoteShownId ??
      (remoteShownTab?.type === "terminal"
        ? remoteShownTab.activePaneId
        : undefined),
    hidden: settings.active,
  });
  const remoteListItems = useMemo(
    () =>
      remoteSelectedRow
        ? remoteOpenItems(
            remote.workspace,
            remotePanels.tabs,
            remotePanels.active?.id,
            remote.view.workspaces?.find(
              (candidate) => candidate.id === remoteSelectedRow.workspaceId,
            )?.chats ?? [],
          )
        : [],
    [
      remoteSelectedRow,
      remote.workspace,
      remote.view.workspaces,
      remotePanels.tabs,
      remotePanels.active?.id,
    ],
  );
  const onRemoteItem = (
    entry: RemoteOpenItem,
    action: "select" | "reveal" | "close" | { rename: string },
  ) => {
    const { item, ownerTab } = entry;
    if (action === "close") {
      if (remotePanelsShell.current.isSideTab(item.id))
        remotePanelsShell.current.close(item.id);
      else closeRemotePanes([item.id]);
      return;
    }
    if (typeof action === "object") {
      if (!remoteManage) return;
      setDialog({
        type: "name",
        title: t("Rename tab"),
        initial: action.rename,
        submit: (name) => remote.actions.rename(ownerTab.id, name),
      });
      return;
    }
    settings.leave();
    if (remotePanelsShell.current.isSideTab(item.id))
      remotePanelsShell.current.select(item.id);
    else {
      remotePanelsShell.current.select(undefined);
      remote.actions.focusPane(item.id);
    }
    setRemoteReveal(
      action === "reveal" && remoteSelectedRow
        ? {
            workspaceId: remoteSelectedRow.workspaceId,
            tabId: ownerTab.id,
            paneId: item.id,
            revision: ++panelRevealRevision.current,
          }
        : undefined,
    );
  };
  const agentProfileId =
    info?.platform !== "windows" && selected?.tab.type === "terminal"
      ? selected.tab.profileId
      : defaultProfileId;
  const agentProfile = info?.profiles.find(
    (profile) => profile.id === agentProfileId,
  );
  const agentCwd = selected?.project.path;
  useEffect(() => {
    if (agentProfile && agentCwd) {
      void loadInstalledAgentClis(agentProfile, agentCwd).catch(
        () => undefined,
      );
    }
  }, [agentProfile, agentCwd]);
  useEffect(() => {
    if (native) void detectCliProviders().catch((e) => console.warn(e));
  }, []);
  const renderPaneLayout = usePaneMotion(workArea);
  const setSession = useCallback(
    (
      update: Session | ((state: Session | undefined) => Session | undefined),
      animate = false,
    ) => {
      const previous = currentSession.current;
      const next = typeof update === "function" ? update(previous) : update;
      // Queued shortcuts must see the updated layout before React renders it.
      currentSession.current = next;
      retainEditorTabs(next);
      retainBrowsers(next);
      retainAndroid(next);
      pluginHost.retainPanels(
        new Set(next ? pluginPanels(next).map((panel) => panel.id) : []),
      );
      const previousSelection = previous ? active(previous) : undefined;
      const nextSelection = next ? active(next) : undefined;
      const sameWorkspace =
        !!previousSelection &&
        !!nextSelection &&
        previousSelection.workspace.id === nextSelection.workspace.id;
      const sameTab =
        sameWorkspace && previousSelection?.tab.id === nextSelection?.tab.id;
      const previousTabRemains =
        !previousSelection ||
        next?.projects.some((project) =>
          project.workspaces.some(
            (workspace) =>
              workspace.id === previousSelection.workspace.id &&
              workspace.tabs.some((tab) => tab.id === previousSelection.tab.id),
          ),
        );
      if (
        previous &&
        previousTabRemains &&
        (previousSelection?.workspace.id !== nextSelection?.workspace.id ||
          previousSelection?.tab.id !== nextSelection?.tab.id)
      )
        settings.leave();
      const motion =
        sameTab && previous && next
          ? animate
            ? "panes"
            : previous.sidebar !== next.sidebar ||
                previous.rightSidebar !== next.rightSidebar
              ? "sidebars"
              : false
          : false;
      renderPaneLayout(() => renderSession(next), motion, !sameTab);
    },
    [renderPaneLayout, settings.leave],
  );
  const relocateAuthoritativeWorkspaceRoot = useCallback(
    async (workspaceId: string, previousRootPath: string, rootPath: string) => {
      const before = currentSession.current;
      const project = before?.projects.find((candidate) =>
        candidate.workspaces.some((workspace) => workspace.id === workspaceId),
      );
      if (!before || !project) return;
      const roots = new Set([
        ...before.projects.map((candidate) => candidate.path),
        ...fileTabs(before)
          .filter((file) => !file.untitled)
          .map((file) => file.root),
      ]);
      const aliases = (
        await Promise.all(
          [...roots].map(async (root) => {
            try {
              return {
                root,
                canonical: await api<string>("resolve_project_entry", {
                  root,
                  relative: "",
                }),
              };
            } catch {
              return null;
            }
          }),
        )
      ).filter(
        (alias): alias is { root: string; canonical: string } => alias !== null,
      );
      const change = { oldPath: previousRootPath, newPath: rootPath };
      const aliasChanges = fileChangeAliases(change, aliases, project.path);
      setSession((state) => {
        if (!state) return state;
        const currentProject = state.projects.find((candidate) =>
          candidate.workspaces.some(
            (workspace) => workspace.id === workspaceId,
          ),
        );
        if (!currentProject || currentProject.path === rootPath) return state;
        const next = applyFileChange(state, aliasChanges, defaultProfileId);
        relocateEditorFiles(state, next, change);
        return next;
      });
    },
    [defaultProfileId, setSession],
  );
  // Panes given to a Host session that no terminal here shows yet, by session id.
  const hostAttachedPanes = useRef(new Map<string, string>());
  /** Rebuilds a shared workspace's terminal tabs as the Host shows them: other devices may have
   * opened, closed, moved or renamed terminals. Tabs the Host left unchanged keep their split
   * sizes; panels that are not terminals stay in their tab. */
  const applyHostLayout = useCallback(
    (workspaceId: string, hostTabs: HostLayoutTab[]) => {
      const state = currentSession.current;
      const project = state?.projects.find((candidate) =>
        candidate.workspaces.some((workspace) => workspace.id === workspaceId),
      );
      const workspace = project?.workspaces.find(
        (candidate) => candidate.id === workspaceId,
      );
      if (!project || !workspace) return;
      const byTerminal = new Map<string, Pane>();
      const owner = new Map<string, TerminalTab>();
      const terminalPanes = new Map<string, Pane>();
      // Ended here while the Host may still list them: never reopened.
      const endedHere = new Set<string>();
      for (const tab of workspace.tabs) {
        if (tab.type !== "terminal") continue;
        for (const pane of panes(tab.layout)) {
          owner.set(pane.id, tab);
          terminalPanes.set(pane.id, pane);
          const runtime = runningTerminal(pane.id);
          if (runtime?.getSnapshot().status === "exited")
            endedHere.add(runtime.sessionId);
          else if (runtime) byTerminal.set(runtime.sessionId, pane);
        }
      }
      const used = new Set<string>();
      const staged: [string, { sessionId: string; sessionEpoch: string }][] =
        [];
      const build = (node: HostLayoutNode): Layout | undefined => {
        if (node.kind === "split") {
          const first = build(node.first);
          const second = build(node.second);
          return first && second
            ? {
                type: "split",
                id: newId(),
                axis: node.axis,
                ratio: 0.5,
                first,
                second,
              }
            : (first ?? second);
        }
        if (!node.live || !node.sessionId || !node.sessionEpoch)
          return undefined;
        if (node.terminal && endedHere.has(node.terminal)) return undefined;
        const shown = node.terminal ? byTerminal.get(node.terminal) : undefined;
        const waiting = terminalPanes.get(
          hostAttachedPanes.current.get(node.sessionId) ?? "",
        );
        if (
          waiting &&
          runningTerminal(waiting.id)?.getSnapshot().status === "exited"
        )
          return undefined;
        const pane =
          shown ??
          (waiting && !runningTerminal(waiting.id) ? waiting : undefined);
        if (pane) {
          used.add(pane.id);
          return pane;
        }
        const added = newPane(project.path);
        staged.push([
          added.id,
          { sessionId: node.sessionId, sessionEpoch: node.sessionEpoch },
        ]);
        used.add(added.id);
        return added;
      };
      const claimed = new Set<string>();
      const hostDerived: TerminalTab[] = [];
      for (const hostTab of hostTabs) {
        let layout = build(hostTab.layout);
        if (!layout) continue;
        const kept = layoutPanes(layout)
          .map((pane) => owner.get(pane.id))
          .find((tab) => tab && !claimed.has(tab.id));
        if (kept) {
          claimed.add(kept.id);
          const unchanged =
            !layoutPanes(kept.layout).some(
              (pane) =>
                runningTerminal(pane.id)?.getSnapshot().status === "exited",
            ) &&
            JSON.stringify(hostTabEntries(hostTab.layout)) ===
              JSON.stringify(
                tabTerminals(kept).map((terminal) => [
                  terminal.id,
                  terminal.nextTo ?? null,
                  terminal.axis ?? null,
                ]),
              );
          if (unchanged) layout = kept.layout;
          else
            for (const panel of layoutPanes(kept.layout))
              if (panel.type !== "terminal")
                layout = {
                  type: "split",
                  id: newId(),
                  axis: "horizontal",
                  ratio: 0.5,
                  first: layout,
                  second: panel,
                };
          hostDerived.push({
            ...kept,
            layout,
            activePaneId: layoutPanes(layout).some(
              (pane) => pane.id === kept.activePaneId,
            )
              ? kept.activePaneId
              : layoutPanes(layout)[0].id,
            customTitle:
              hostTab.name === tabTitle(kept) ? kept.customTitle : hostTab.name,
          });
        } else {
          const tab = newTab(project.path, defaultProfileId);
          hostDerived.push({
            ...tab,
            layout,
            activePaneId: layoutPanes(layout)[0].id,
            customTitle:
              hostTab.name === tabTitle(tab) ? undefined : hostTab.name,
          });
        }
      }
      // Terminals here the Host does not show: a running one is shared on the next refresh
      // and keeps its place; one that ended (closed on another device) goes.
      const ended: string[] = [];
      const pending: TerminalTab[] = [];
      for (const tab of workspace.tabs) {
        if (tab.type !== "terminal") continue;
        let rest: Layout | null = tab.layout;
        for (const pane of layoutPanes(tab.layout)) {
          if (pane.type !== "terminal") {
            if (claimed.has(tab.id)) rest = rest && removePane(rest, pane.id);
            continue;
          }
          const runtime = runningTerminal(pane.id);
          const running = runtime && runtime.getSnapshot().status !== "exited";
          if (used.has(pane.id) || !running) {
            if (!used.has(pane.id)) ended.push(pane.id);
            rest = rest && removePane(rest, pane.id);
          }
        }
        if (rest && panes(rest).length > 0)
          pending.push({
            ...tab,
            id: claimed.has(tab.id) ? newId() : tab.id,
            layout: rest,
            activePaneId: layoutPanes(rest)[0].id,
          });
      }
      const queue = [...hostDerived, ...pending];
      const tabs: Workspace["tabs"] = [];
      for (const tab of workspace.tabs)
        if (tab.type !== "terminal") tabs.push(tab);
        else if (queue.length > 0) tabs.push(queue.shift()!);
      tabs.push(...queue);
      // Like a local workspace, a shared one never stays without a tab.
      if (tabs.length === 0) tabs.push(newTab(project.path, defaultProfileId));
      for (const [paneId, attach] of staged) {
        stageAttachedTerminal(paneId, attach);
        hostAttachedPanes.current.set(attach.sessionId, paneId);
      }
      const original = workspace.tabs;
      setSession((current) =>
        current
          ? updateWorkspace(current, workspaceId, (candidate) =>
              // Changed here meanwhile: the next refresh compares again.
              candidate.tabs !== original
                ? candidate
                : {
                    ...candidate,
                    tabs,
                    activeTabId: tabs.some(
                      (tab) => tab.id === candidate.activeTabId,
                    )
                      ? candidate.activeTabId
                      : tabs[0].id,
                  },
            )
          : current,
      );
      if (ended.length > 0)
        closeTerminals(ended, workspaceId, workspaceBackend);
    },
    [defaultProfileId, setSession, workspaceBackend],
  );
  /** Starts the shells of a workspace's terminal panes no tab has shown yet (lazy restore). */
  const startSharedTerminals = useCallback(
    async (workspaceId: string) => {
      const workspace = currentSession.current?.projects
        .flatMap((project) => project.workspaces)
        .find((candidate) => candidate.id === workspaceId);
      const starting: Promise<void>[] = [];
      for (const tab of workspace?.tabs ?? []) {
        if (tab.type !== "terminal") continue;
        for (const pane of panes(tab.layout)) {
          if (runningTerminal(pane.id) || isAgentTerminal(pane.id)) continue;
          const profile = info?.profiles.find(
            (candidate) => candidate.id === (pane.profileId || tab.profileId),
          );
          if (!profile) continue;
          starting.push(
            terminalFor(pane, profile)
              .startInBackground()
              .catch(() => {}),
          );
        }
      }
      await Promise.all(starting);
    },
    [info?.profiles],
  );
  /** Applies the chat tab changes of a shared workspace's Host sync without changing the
   * selected tab; closing a tab here never deletes its thread. */
  const applyHostChatTabs = useCallback(
    (workspaceId: string, change: HostChatTabChange) =>
      setSession((current) => {
        const project = current?.projects.find((candidate) =>
          candidate.workspaces.some(
            (workspace) => workspace.id === workspaceId,
          ),
        );
        if (!current || !project) return current;
        return updateWorkspace(current, workspaceId, (workspace) => {
          const threads = new Map(change.set);
          const known = new Set(workspace.tabs.map((tab) => tab.id));
          const next = removeTabs(
            {
              ...workspace,
              tabs: [
                ...workspace.tabs.map((tab) =>
                  tab.type === "thread" && threads.has(tab.id)
                    ? { ...tab, threadId: threads.get(tab.id)! }
                    : tab,
                ),
                ...change.add
                  .filter(([tabId]) => !known.has(tabId))
                  .map(([tabId, threadId]): ThreadTab => ({
                    ...newThreadTab(),
                    id: tabId,
                    threadId,
                  })),
              ],
            },
            new Set(change.remove),
            project.path,
            defaultProfileId,
          );
          return next;
        });
      }),
    [defaultProfileId, setSession],
  );
  const remoteWorkspaces = useRemoteWorkspaces(
    session,
    currentSession,
    relocateAuthoritativeWorkspaceRoot,
    workspaceBackend,
    remoteSignedIn,
    applyHostLayout,
    startSharedTerminals,
    applyHostChatTabs,
  );
  // The partner reopened one of this Host's recent workspaces (D6): open it like a local one,
  // without moving the owner's selection, and say who did.
  useEffect(() => {
    if (!native) return;
    const off = listen<{ name: string; rootPath: string; by: string }>(
      "embedded-host-open",
      ({ payload }) => {
        setSession((state) => {
          // Already open here (a repeated request): nothing to add.
          if (
            !state ||
            state.projects.some(
              (project) =>
                project.path === payload.rootPath && project.workspaces.length,
            )
          )
            return state;
          const next = addWorkspace(
            state,
            payload.rootPath,
            defaultProfileId,
            payload.name,
          );
          const before = state.projects.find(
            (project) => project.path === payload.rootPath,
          );
          return {
            ...next,
            activeProjectId: state.activeProjectId,
            projects: next.projects.map((project) =>
              project.path === payload.rootPath && before
                ? { ...project, activeWorkspaceId: before.activeWorkspaceId }
                : project,
            ),
          };
        });
        void reportAppNotification({
          kind: "info",
          title: t("Remote"),
          body: t("{device} opened {name}", {
            device: payload.by,
            name: payload.name,
          }),
        });
      },
    );
    return () => void off.then((stop) => stop());
  }, [defaultProfileId, setSession]);
  const applySharedHostWorkspaceState = useCallback(
    async (
      workspaceId: string,
      rootPath: string,
      hostState: SharedHostWorkspaceState,
      isCurrent: () => boolean = () => true,
    ) => {
      if (sharedHostMutation.current === workspaceId) {
        sharedHostDeferredState.current = { workspaceId, state: hostState };
        return;
      }
      const cached = sharedHostView.current;
      if (
        cached?.workspaceId === workspaceId &&
        cached.state.context.runtimeId === hostState.context.runtimeId &&
        cached.state.context.workspaceEpoch ===
          hostState.context.workspaceEpoch &&
        BigInt(cached.state.domainRevision) > BigInt(hostState.domainRevision)
      )
        return;
      const aliases = await sharedHostTerminalAliases(workspaceId);
      if (!isCurrent()) return;
      const reconciled = aliases.map((alias) => {
        const location = sharedHostPaneLocation(hostState, alias.hostPaneId);
        if (!location) return alias;
        const destination = aliases.find(
          (candidate) => candidate.hostTabId === location.tabId,
        );
        return {
          ...alias,
          desktopTabId:
            destination?.desktopTabId ??
            (alias.hostTabId === location.tabId
              ? alias.desktopTabId
              : location.tabId),
          hostTabId: location.tabId,
        };
      });
      for (let index = 0; index < aliases.length; index++) {
        const alias = aliases[index];
        const next = reconciled[index];
        if (
          alias.desktopPaneId !== next.desktopPaneId ||
          alias.desktopTabId !== next.desktopTabId ||
          alias.hostPaneId !== next.hostPaneId ||
          alias.hostTabId !== next.hostTabId
        )
          await saveSharedHostTerminalAlias(workspaceId, next).catch((error) =>
            setErrorState(errorMessage(error)),
          );
      }
      if (!isCurrent()) return;
      const latestView = sharedHostView.current;
      if (
        latestView?.workspaceId === workspaceId &&
        latestView.state.context.runtimeId === hostState.context.runtimeId &&
        latestView.state.context.workspaceEpoch ===
          hostState.context.workspaceEpoch &&
        BigInt(latestView.state.domainRevision) >
          BigInt(hostState.domainRevision)
      )
        return;
      sharedHostView.current = {
        workspaceId,
        state: hostState,
        aliases: reconciled,
      };
      const current = currentSession.current;
      if (!current) return;
      const merged = mergeSharedHostWorkspace(
        current,
        workspaceId,
        rootPath,
        defaultProfileId,
        hostState,
        reconciled,
      );
      if (merged !== current) setSession(merged);
    },
    [defaultProfileId, setSession],
  );
  useEffect(() => {
    if (
      !sharedHostBackend ||
      !info ||
      !sharedActiveWorkspaceId ||
      !sharedActiveWorkspaceName ||
      !sharedActiveProjectPath
    )
      return;
    const workspaceId = sharedActiveWorkspaceId;
    const workspaceName = sharedActiveWorkspaceName;
    const rootPath = sharedActiveProjectPath;
    let alive = true;
    const initialRetryDelay = 250;
    const maxRetryDelay = 5_000;
    let retryDelay = initialRetryDelay;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let snapshotTimer: ReturnType<typeof setTimeout> | undefined;
    type WorkspaceAttempt = {
      failed: boolean;
      processing: boolean;
      pendingBytes: number;
      pending: string[];
      assembler?: WorkspaceStreamAssembler;
      eventChannel?: ReturnType<typeof sharedHostChannel>;
      snapshotReady: boolean;
    };
    let currentAttempt: WorkspaceAttempt | undefined;
    let subscribeQueue: Promise<void> = Promise.resolve();

    const isCurrent = (attempt: WorkspaceAttempt) =>
      alive && currentAttempt === attempt && !attempt.failed;

    const clearAttempt = (attempt: WorkspaceAttempt) => {
      clearTimeout(snapshotTimer);
      snapshotTimer = undefined;
      attempt.assembler?.dispose();
      attempt.assembler = undefined;
      attempt.pending.length = 0;
      attempt.pendingBytes = 0;
      if (attempt.eventChannel) attempt.eventChannel.onmessage = () => {};
    };

    const clearRecoveryStatus = () => {
      setSharedWorkspaceStreamStatus((status) =>
        status?.workspaceId === workspaceId ? undefined : status,
      );
    };

    const fail = (attempt: WorkspaceAttempt, message?: string) => {
      if (!isCurrent(attempt)) return;
      attempt.failed = true;
      clearAttempt(attempt);
      if (sharedHostView.current?.workspaceId === workspaceId)
        sharedHostView.current = undefined;
      setSharedWorkspaceStreamStatus({
        workspaceId,
        status: message ? "unavailable" : "reconnecting",
        ...(message ? { message } : {}),
      });
      const delay = retryDelay;
      retryDelay = Math.min(retryDelay * 2, maxRetryDelay);
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        if (alive && currentAttempt === attempt) void connect();
      }, delay);
    };

    const aliasesUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId?: string }>).detail;
      if (detail?.workspaceId !== workspaceId) return;
      const attempt = currentAttempt;
      if (!attempt || !isCurrent(attempt)) return;
      void sharedWorkspaceState(workspaceId)
        .then((hostState) =>
          isCurrent(attempt)
            ? applySharedHostWorkspaceState(
                workspaceId,
                rootPath,
                hostState,
                () => isCurrent(attempt),
              )
            : undefined,
        )
        .catch(() => fail(attempt));
    };
    window.addEventListener(sharedHostAliasesUpdatedEvent, aliasesUpdated);

    async function drain(attempt: WorkspaceAttempt) {
      if (attempt.processing || !attempt.assembler || !isCurrent(attempt))
        return;
      attempt.processing = true;
      try {
        while (attempt.pending.length && isCurrent(attempt)) {
          const raw = attempt.pending.shift()!;
          attempt.pendingBytes -= new TextEncoder().encode(raw).byteLength;
          const value = await attempt.assembler!.push(raw);
          if (!value || !isCurrent(attempt)) continue;
          if (value.state) {
            await applySharedHostWorkspaceState(
              workspaceId,
              rootPath,
              value.state as unknown as SharedHostWorkspaceState,
              () => isCurrent(attempt),
            );
            if (!isCurrent(attempt)) continue;
          }
          await acknowledgeSharedWorkspaceStream(
            value.ack.data as unknown as Parameters<
              typeof acknowledgeSharedWorkspaceStream
            >[0],
          );
          if (!isCurrent(attempt)) continue;
          if (value.state) {
            clearTimeout(snapshotTimer);
            snapshotTimer = undefined;
            if (!attempt.snapshotReady) {
              attempt.snapshotReady = true;
              retryDelay = initialRetryDelay;
              clearRecoveryStatus();
            }
          }
        }
      } catch {
        fail(attempt);
      } finally {
        attempt.processing = false;
        if (attempt.pending.length && isCurrent(attempt)) void drain(attempt);
      }
    }

    async function connect() {
      if (!alive) return;
      const attempt: WorkspaceAttempt = {
        failed: false,
        processing: false,
        pendingBytes: 0,
        pending: [] as string[],
        snapshotReady: false,
      };
      currentAttempt = attempt;
      try {
        const bindings = await sharedHostWorkspaceBindings([workspaceId]);
        if (!isCurrent(attempt)) return;
        if (!bindings.bindings) {
          fail(
            attempt,
            bindings.bindingError ??
              t("The local Host workspace bindings are unavailable."),
          );
          return;
        }
        const binding = bindings.bindings.find(
          (candidate) => candidate.workspaceId === workspaceId,
        );
        if (!binding) {
          fail(
            attempt,
            t("The workspace has no authoritative local Host binding."),
          );
          return;
        }
        if (binding.state === "retired") {
          fail(
            attempt,
            t(
              "This workspace was retired by the local Host. Its local project and drafts are preserved; reconnecting will not import it again.",
            ),
          );
          return;
        }
        if (binding.state === "pending") {
          fail(
            attempt,
            t("The local Host is still resolving this workspace binding."),
          );
          return;
        }
        if (binding.state === "missing") {
          if (binding.previousRootPath) {
            fail(
              attempt,
              t(
                "The local Host no longer has this imported workspace. Its local project and drafts are preserved.",
              ),
            );
            return;
          }
          // A missing, never-imported ID is the only state that permits the
          // initial local setup import. Retired IDs remain unavailable above.
          await importSharedWorkspace(workspaceId, workspaceName, rootPath);
        }
        if (!isCurrent(attempt)) return;
        const current = await sharedWorkspaceState(workspaceId);
        if (!isCurrent(attempt)) return;
        await applySharedHostWorkspaceState(
          workspaceId,
          rootPath,
          current,
          () => isCurrent(attempt),
        );
        if (!isCurrent(attempt)) return;

        const eventChannel = sharedHostChannel((event: SharedHostEvent) => {
          if (!isCurrent(attempt)) return;
          if (event.type === "transportLost") {
            fail(attempt);
            return;
          }
          if (event.type !== "frame" || event.value.stream !== "workspace")
            return;
          const raw = JSON.stringify(event.value.frame);
          const size = new TextEncoder().encode(raw).byteLength;
          if (
            attempt.pendingBytes + size > 8 * 1024 * 1024 ||
            attempt.pending.length >= 1024
          ) {
            fail(attempt);
            return;
          }
          attempt.pending.push(raw);
          attempt.pendingBytes += size;
          void drain(attempt);
        });
        attempt.eventChannel = eventChannel;

        // Do not allow a stale, still-pending subscribe request to register
        // after a newer attempt has already installed its channel.
        const previousSubscribe = subscribeQueue;
        let releaseSubscribe!: () => void;
        subscribeQueue = new Promise<void>((resolve) => {
          releaseSubscribe = resolve;
        });
        await previousSubscribe;
        if (!isCurrent(attempt)) {
          releaseSubscribe();
          return;
        }
        try {
          const metadata = await sharedHostRpc(
            {
              method: "workspace.subscribe",
              params: { context: current.context, cursor: null },
            },
            eventChannel,
          );
          if (!isCurrent(attempt)) return;
          attempt.assembler = new WorkspaceStreamAssembler(
            current.context,
            metadata,
            validateSharedWorkspaceFrame,
          );
          snapshotTimer = setTimeout(() => {
            if (!isCurrent(attempt)) return;
            try {
              attempt.assembler?.expire();
            } catch {
              fail(attempt);
            }
          }, 30_000);
          await drain(attempt);
        } finally {
          releaseSubscribe();
        }
      } catch {
        fail(attempt);
      }
    }

    void connect();

    return () => {
      alive = false;
      clearTimeout(retryTimer);
      retryTimer = undefined;
      if (currentAttempt) {
        currentAttempt.failed = true;
        clearAttempt(currentAttempt);
      }
      clearRecoveryStatus();
      window.removeEventListener(sharedHostAliasesUpdatedEvent, aliasesUpdated);
    };
  }, [
    applySharedHostWorkspaceState,
    defaultProfileId,
    info,
    sharedHostBackend,
    setSession,
    sharedActiveProjectPath,
    sharedActiveWorkspaceId,
    sharedActiveWorkspaceName,
  ]);
  useAgentControlBridge(
    session,
    () => currentSession.current,
    setSession,
    (id, terminal) => closeGuard.confirm(new Set([id]), terminal ? [id] : []),
    async (operation, trash) => {
      if (fileOperationBusy.current || closing.current || updater.busy.current)
        throw new Error("TARGET_BUSY");
      fileOperationBusy.current = true;
      let resume: (() => void) | undefined;
      try {
        let verifyTrashBuffers: (() => void) | undefined;
        if (trash) {
          const current = currentSession.current;
          const targetProject = current?.projects.find(
            (p) => p.id === trash.projectId,
          );
          if (!current || !targetProject) throw new Error("TARGET_NOT_FOUND");
          const path = `${targetProject.path}/${trash.relativePath}`;
          const canonical = `${trash.projectPath}/${trash.relativePath}`;
          if (
            current.projects.some(
              (p) =>
                containsPath(path, p.path) || containsPath(canonical, p.path),
            )
          )
            throw new Error("TARGET_BUSY");
          const files = fileTabs(current).filter(
            (file) =>
              containsPath(path, absoluteFilePath(file)) ||
              containsPath(
                canonical,
                loadedEditor(file)?.path ?? absoluteFilePath(file),
              ),
          );
          const documents = [
            ...new Set(
              files.flatMap((file) => {
                const document = loadedEditor(file);
                return document ? [document] : [];
              }),
            ),
          ];
          const captured = documents.map((document) => ({
            document,
            revision: document.trashRevision(),
            dirty: document.dirty,
          }));
          const check = () => {
            if (currentSession.current !== current)
              throw new Error("REVISION_CONFLICT");
            if (Date.now() >= Number(trash.notAfterMillis))
              throw new Error("DEADLINE_EXCEEDED");
            const loaded = new Set(
              files.map((file) => loadedEditor(file)).filter(Boolean),
            );
            if (
              loaded.size !== captured.length ||
              captured.some(({ document }) => !loaded.has(document))
            )
              throw new Error("REVISION_CONFLICT");
            for (const { document, revision } of captured) {
              const now = document.trashRevision();
              if (
                now.documentId !== revision.documentId ||
                now.path !== revision.path ||
                now.bufferRevision !== revision.bufferRevision
              )
                throw new Error("REVISION_CONFLICT");
            }
          };
          verifyTrashBuffers = check;
          const buffers = captured
            .filter((v) => v.dirty)
            .map(({ revision }) => {
              if (!revision.path.startsWith(`${trash.projectPath}/`))
                throw new Error("SCOPE_DENIED");
              return {
                documentId: revision.documentId,
                relativePath: revision.path.slice(trash.projectPath.length + 1),
                bufferRevision: revision.bufferRevision,
                diskRevision: revision.diskRevision,
              };
            });
          const plan = await api<{ planHash: string; awaitingUser: boolean }>(
            "agent_control_file_trash_prepare",
            {
              operationId: trash.operationId,
              nonce: trash.nonce,
              buffers,
            },
          );
          if (plan.awaitingUser !== buffers.length > 0)
            throw new Error("REVISION_CONFLICT");
          if (plan.awaitingUser) {
            const approve = async (choice: "save" | "discard") => {
              check();
              await api("agent_control_file_trash_decide", {
                operationId: trash.operationId,
                nonce: trash.nonce,
                planHash: plan.planHash,
                approved: choice === "discard",
              });
            };
            if (
              !(await closeGuard.confirm(new Set(files.map((f) => f.id)), [], {
                description: t(
                  "An agent requested moving “{path}” to Trash. Saving changes will require the agent to request Trash again for the saved version.",
                  { path: trash.relativePath },
                ),
                onDecision: approve,
                isActive: async () => {
                  check();
                  return await api<boolean>(
                    "agent_control_file_trash_pending",
                    {
                      operationId: trash.operationId,
                      nonce: trash.nonce,
                      planHash: plan.planHash,
                    },
                  );
                },
              }))
            ) {
              await api("agent_control_file_trash_decide", {
                operationId: trash.operationId,
                nonce: trash.nonce,
                planHash: plan.planHash,
                approved: false,
              }).catch(() => {});
              throw new Error("CONTROL_REVOKED");
            }
          }
        }
        resume = await pauseEditorFileOperations();
        verifyTrashBuffers?.();
        return await operation();
      } finally {
        resume?.();
        fileOperationBusy.current = false;
      }
    },
    (result, canonicalChange) => applyDiskFileChange(result, canonicalChange),
    gitApproval.confirm,
    (ids, decision) => {
      if (fileOperationBusy.current || closing.current || updater.busy.current)
        throw new Error("TARGET_BUSY");
      return closeGuard.confirm(ids, [], decision);
    },
    () => git.refresh(),
    () => {
      if (
        fileOperationBusy.current ||
        closing.current ||
        updater.busy.current ||
        folderPickerBusy.current
      )
        throw new Error("TARGET_BUSY");
      const container = terminalLayout.current;
      return !settings.activeRef.current && container?.isConnected
        ? { width: container.clientWidth, height: container.clientHeight }
        : null;
    },
  );
  useEffect(
    () =>
      setPluginCloseHandler(async (owner) => {
        const ids = new Set(
          (currentSession.current ? pluginPanels(currentSession.current) : [])
            .filter((p) => p.owner === owner)
            .map((p) => p.id),
        );
        return closeGuard.confirm(ids, []);
      }),
    [closeGuard.confirm],
  );
  const [focusedPlugin, setFocusedPlugin] = useState<string | null>(null);
  const focusedSidebar = selected?.workspace.pluginSidebars?.find(
    (panel) =>
      panel.id === focusedPlugin &&
      (session?.sidebar === panel.viewType ||
        session?.rightSidebar === panel.viewType),
  );
  const hostContext = {
    projectPath: selected?.project.path ?? null,
    workspaceName: selected?.workspace.name ?? null,
    activePanelId:
      !settings.active && selected
        ? (activePanel(selected.tab)?.id ?? null)
        : null,
    viewType:
      !settings.active && selected
        ? ((activePanel(selected.tab)?.type === "plugin"
            ? (activePanel(selected.tab) as import("./model").PluginPanel)
                .viewType
            : activePanel(selected.tab)?.type) ?? null)
        : null,
    appearance: theme.snapshot.appearance,
    themeRevision: theme.snapshot.sourceRevision,
  };
  if (focusedSidebar && !settings.active) {
    hostContext.activePanelId = focusedSidebar.id;
    hostContext.viewType = focusedSidebar.viewType;
  }
  useEffect(() => {
    const focus = (event: FocusEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest(".terminal-stage, .tab-bar") &&
        !target.closest(".sidebar")
      )
        setFocusedPlugin(null);
    };
    document.addEventListener("focusin", focus);
    return () => document.removeEventListener("focusin", focus);
  }, []);
  useEffect(() => {
    pluginHost.setContext(hostContext);
    pluginHost.openView = async (viewType, value) => {
      const state = currentSession.current;
      const selection = state && active(state);
      if (!state || !selection) throw new Error(t("Open a workspace first."));
      const entry = pluginHost.catalog.entries.find((e) =>
        e.manifest?.contributes?.views?.some((v) => v.id === viewType),
      );
      const view = entry?.manifest?.contributes?.views?.find(
        (v) => v.id === viewType,
      );
      if (!entry || !view) throw new Error(t("Unknown plugin view."));
      if (view.placement === "sidebar") {
        const existing = selection.workspace.pluginSidebars?.find(
          (p) => p.viewType === viewType,
        );
        const panel = existing ?? {
          type: "plugin" as const,
          id: newId(),
          title: view.title,
          owner: entry.id,
          viewType,
          stateVersion: view.stateVersion,
          state: value,
        };
        const side = state.sidebarSides[viewType as SidebarPanel] ?? "left";
        const next = updateWorkspace(state, selection.workspace.id, (w) => ({
          ...w,
          pluginSidebars: existing
            ? w.pluginSidebars
            : [...(w.pluginSidebars ?? []), panel],
        }));
        setSession(moveSidebar(next, viewType as SidebarPanel, side));
        settings.leave();
        return panel.id;
      }
      const existing =
        !view.multiple &&
        pluginPanels(state).find(
          (p) =>
            p.viewType === viewType &&
            selection.workspace.tabs.some(
              (t) =>
                t.id === p.id ||
                (t.type === "terminal" &&
                  layoutPanes(t.layout).some((pane) => pane.id === p.id)),
            ),
        );
      const panel = existing || {
        type: "plugin" as const,
        id: newId(),
        title: view.title,
        owner: entry.id,
        viewType,
        stateVersion: view.stateVersion,
        state: value,
      };
      setSession(
        updateWorkspace(state, selection.workspace.id, (w) => {
          const parent = w.tabs.find(
            (t) =>
              t.id === panel.id ||
              (t.type === "terminal" &&
                layoutPanes(t.layout).some((p) => p.id === panel.id)),
          );
          return {
            ...w,
            tabs: parent
              ? w.tabs.map((t) =>
                  t === parent && t.type === "terminal"
                    ? { ...t, activePaneId: panel.id }
                    : t,
                )
              : [...w.tabs, panel],
            activeTabId: parent?.id ?? panel.id,
          };
        }),
      );
      settings.leave();
      return panel.id;
    };
    if (session) pluginHost.start();
    pluginHost.panelOwner = (id) =>
      currentSession.current
        ? pluginPanels(currentSession.current).find((panel) => panel.id === id)
            ?.owner
        : undefined;
    pluginHost.retainPanels(
      new Set(session ? pluginPanels(session).map((panel) => panel.id) : []),
    );
    pluginHost.theme(theme.snapshot.revision, theme.snapshot.appearance);
  }, [session, theme.snapshot, focusedPlugin, settings.active, settings.leave]);
  const [error, setErrorState] = useState("");
  const setError = useCallback((message: string) => {
    setErrorState(message);
    if (message) void reportAppNotification({ body: message });
  }, []);
  const [diffRevision, setDiffRevision] = useState(0);
  useWindowZoom(setError);
  const [restoreError, setRestoreError] = useState("");
  useEffect(
    () =>
      subscribeEditorSaves((id, location) => {
        setSession((state) =>
          state
            ? updateFile(state, id, (file) => {
                const { untitled: _untitled, ...saved } = file;
                return {
                  ...saved,
                  ...location,
                  title: basename(location.relative, location.root),
                };
              })
            : state,
        );
      }),
    [setSession],
  );
  const setPaneNotice = useCallback((body: string) => {
    if (body) void reportAppNotification({ body, kind: "info" });
  }, []);
  const cliIntegrations = useCliIntegrations(
    !settings.active && selected ? activePanel(selected.tab)?.id : undefined,
    setError,
    setPaneNotice,
  );
  const cliUpdates = useCliUpdates((command) => runInNewTab(command), setError);
  const agentUsage = useAgentUsage();
  // Host terminals' quota joins the local one, keyed by pane (`pane:<id>`) for their dots.
  const workspaceUsage = remoteUsage.entries.length
    ? {
        entries: [
          ...(agentUsage.usage.failed ? [] : agentUsage.usage.entries),
          ...remoteUsage.entries,
        ],
        now: Math.max(agentUsage.usage.now, remoteUsage.now),
        failed: false,
      }
    : agentUsage.usage;
  // A remote chat is a side tab shown instead of the terminals.
  const shownTab = remoteSelectedRow
    ? (remotePanels.active ??
      remote.workspace?.tabs.find(
        (tab) => tab.id === remote.workspace?.activeTabId,
      ) ??
      remote.workspace?.tabs[0])
    : session && active(session)?.tab;
  useThreadStatus(session, shownTab);
  const agentNotifications = useAgentNotifications(
    session,
    setError,
    setPaneNotice,
  );
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const folderPickerBusy = useRef(false);
  const [browsing, setBrowsing] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [projectSource, setProjectSource] = useState<Exclude<
    SourceKind,
    "local"
  > | null>(null);
  const [terminalOverview, setTerminalOverview] = useState(false);
  usePointerFocus(
    preferences.focusFollowsPointer && !terminalOverview && !settings.active,
    terminalLayout,
  );
  const savingEnabled = useRef(false);
  const [autosavePaused, setAutosavePaused] = useState(false);
  const autosaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closing = useRef(false);
  const [stoppingForClose, setStoppingForClose] = useState<
    "stopping" | "cancelling" | null
  >(null);
  const cancelClose = useRef(false);
  const closeDescriptionId = useId();
  const cancelCloseButton = useRef<HTMLButtonElement>(null);
  const requestCancelClose = () => {
    cancelClose.current = true;
    setStoppingForClose("cancelling");
  };
  const prepareAndroidRemoval = async (ids: ReadonlySet<string>) => {
    if (
      !androidTabs(currentSession.current).some(
        (tab) => ids.has(tab.id) && tab.deviceId,
      )
    )
      return true;
    if (closing.current) return false;
    closing.current = true;
    cancelClose.current = false;
    flushSync(() => setStoppingForClose("stopping"));
    try {
      await stopLastAndroidViews(ids, () => currentSession.current);
      return !cancelClose.current;
    } catch (reason) {
      setError(errorMessage(reason));
      return false;
    } finally {
      closing.current = false;
      setStoppingForClose(null);
    }
  };
  useEffect(() => {
    configureAndroid({
      change: (id, change) => {
        if (!closing.current)
          setSession((state) =>
            state ? updateAndroid(state, id, change) : state,
          );
      },
      session: () => currentSession.current,
      commit: (update) => {
        setSession((state) => (state ? update(state) : state));
        // Setup can fill the already-selected Android placeholder in place.
        settings.leave();
      },
      blocked: () =>
        closing.current || updater.busy.current || fileOperationBusy.current,
    });
  }, [setSession, settings.leave]);
  useEffect(() => {
    if (!native) return;
    const listener = listen<OpenIntent>(
      "android-open-request",
      ({ payload }) => {
        void receiveAndroidOpen(payload).catch((error) =>
          reportAndroidError(errorMessage(error)),
        );
      },
    );
    return () => {
      void listener.then((stop) => stop()).catch(() => {});
    };
  }, []);
  const prepareClose = async (showProgress = true) => {
    try {
      const release = await prepareApplicationClose(
        closeGuard.confirm,
        async () => {
          // A debounce from an earlier layout must not overtake the final save.
          clearTimeout(autosaveTimer.current);
          flushSync(() => setAutosavePaused(true));
          // A failed recovery blocks closing; a normal final save can retry
          // earlier autosave failures through saveSession's existing queue.
          if (!savingEnabled.current) await waitForSessionSaves();
          if (currentSession.current && savingEnabled.current) {
            await saveSession(captureEditorPositions(currentSession.current));
          }
        },
        showProgress
          ? () => {
              cancelClose.current = false;
              // Enter the modal before saving; edits must not race the final session.
              flushSync(() => setStoppingForClose("stopping"));
              return {
                cancelled: () => cancelClose.current,
                release: () => setStoppingForClose(null),
              };
            }
          : undefined,
      );
      if (!release) {
        setAutosavePaused(false);
        return null;
      }
      return async () => {
        try {
          await release();
        } finally {
          setAutosavePaused(false);
        }
      };
    } catch (error) {
      setAutosavePaused(false);
      throw error;
    }
  };
  const updater = useUpdater(!!info, async () => {
    if (closing.current || fileOperationBusy.current) return null;
    return prepareClose(false);
  });
  useExternalFiles({
    enabled: native,
    ready: !!session && !!info,
    blocked: () =>
      closing.current || updater.busy.current || fileOperationBusy.current,
    process: async (path, isCurrent) => {
      const state = currentSession.current;
      if (!state || !info) return false;
      const location = await api<ResolvedExternalFile>(
        "resolve_external_file",
        { path, roots: state.projects.map((project) => project.path) },
      );
      if (!isCurrent()) return false;
      if (closing.current || updater.busy.current || fileOperationBusy.current)
        return false;
      const latestSession = currentSession.current;
      if (!latestSession) return false;
      // Another process can send this request: ask before a new folder becomes a project.
      if (
        !latestSession.projects.some(
          (project) => project.path === location.root,
        )
      ) {
        const accepted = await ask(
          `Open ${location.root}/${location.relative} in Lomi? Its folder will be added as a project.`,
          { title: "Open file", kind: "warning" },
        );
        if (!accepted) return true;
        if (!isCurrent()) return false;
      }
      setSession(
        openExternalFile(currentSession.current ?? latestSession, location),
      );
      settings.leave();
      setTerminalOverview(false);
      return true;
    },
    onError: setError,
  });
  // A click on a chat notification opens the thread wherever it lives.
  const revealThread = useRef<(threadId: string) => void>(() => {});
  revealThread.current = (threadId) => {
    for (const project of session?.projects ?? [])
      for (const workspace of project.workspaces)
        for (const tab of workspace.tabs) {
          const pane = (
            tab.type === "terminal" ? layoutPanes(tab.layout) : [tab]
          ).find(
            (item) => item.type === "thread" && item.threadId === threadId,
          );
          if (pane)
            return void selectProject(project.path, {
              workspaceId: workspace.id,
              tabId: tab.id,
              paneId: pane.id,
              revealPane: true,
            });
        }
  };
  useEffect(() => {
    if (!native) return;
    const stop = listen<string>("ai-thread-reveal", (event) =>
      revealThread.current(event.payload),
    );
    return () => void stop.then((unlisten) => unlisten());
  }, []);
  useEffect(() => {
    if (!native) return;
    const stop = listen("plugin-restart-request", () => {
      void (async () => {
        if (
          closing.current ||
          fileOperationBusy.current ||
          updater.busy.current
        )
          return;
        closing.current = true;
        let release: ReleaseClosePreparation | null = null;
        let restarting = false;
        try {
          release = await prepareClose();
          if (!release) return;
          await api("restart_plugins");
          restarting = true;
        } catch (error) {
          setError(errorMessage(error));
        } finally {
          if (!restarting && release) {
            await release().catch((error) => setError(errorMessage(error)));
          }
          closing.current = false;
        }
      })();
    });
    return () => {
      void stop.then((stop) => stop()).catch(() => {});
    };
  }, [closeGuard.confirm]);
  const git = useGit(selected?.project.path ?? "");
  const closeProjectMenu = useCallback(() => setProjectMenuOpen(false), []);

  useEffect(() => {
    configureBrowsers(
      (id, change) =>
        setSession((state) =>
          state ? updateBrowser(state, id, change) : state,
        ),
      (id, url) =>
        setSession((state) => {
          if (!state) return state;
          const workspace = state.projects
            .flatMap((project) => project.workspaces)
            .find((workspace) =>
              workspace.tabs.some((tab) =>
                tab.type === "browser"
                  ? tab.id === id
                  : tab.type === "terminal" &&
                    layoutPanes(tab.layout).some((pane) => pane.id === id),
              ),
            );
          if (!workspace || !browserTabs(state).some((tab) => tab.id === id))
            return state;
          const added = newBrowserTab(url);
          return updateWorkspace(state, workspace.id, (current) => ({
            ...current,
            tabs: [...current.tabs, added],
            activeTabId: added.id,
          }));
        }),
      setError,
    );
  }, [setSession]);

  useEffect(() => {
    if (preferences.error) setError(preferences.error);
  }, [preferences.error]);
  useEffect(() => {
    if (!native) return;
    let current = true;
    void initialize()
      .then(({ info, saved, restoreError }) => {
        if (!current) return;
        configureTerminalRenderer(info.terminalRenderer ?? "webgl");
        setInfo(info);
        setSession(restoreSession(saved, info));
        setRestoreError(restoreError);
        savingEnabled.current = !restoreError;
      })
      .catch((error) => {
        if (current) setError(errorMessage(error));
      });
    return () => {
      current = false;
    };
  }, []);
  useEffect(() => {
    configureTerminals(
      (id, cwd) =>
        setSession((state) =>
          state ? updateDirectories(state, { [id]: cwd }) : state,
        ),
      setError,
    );
  }, []);
  useEffect(() => {
    if (!session || !savingEnabled.current || autosavePaused) return;
    const timer = setTimeout(() => {
      const latest = currentSession.current;
      if (latest)
        void saveSession(captureEditorPositions(latest)).catch((error) =>
          setError(
            t("Could not save the session: {error}", {
              error: errorMessage(error),
            }),
          ),
        );
    }, 400);
    autosaveTimer.current = timer;
    return () => clearTimeout(timer);
  }, [session, autosavePaused, restoreError]);
  const recoveringSession = useRef(false);
  useEffect(() => {
    if (!restoreError) return;
    void reportAppNotification({
      title: t("Session recovery required"),
      body: restoreError,
      action: "recover-session",
    });
    return registerNotificationAction("recover-session", {
      label: t("Save current layout instead"),
      run: async () => {
        const latest = currentSession.current;
        if (!latest || recoveringSession.current) return;
        recoveringSession.current = true;
        try {
          await saveSession(captureEditorPositions(latest), true);
          savingEnabled.current = true;
          setRestoreError("");
        } finally {
          recoveringSession.current = false;
        }
      },
    });
  }, [restoreError]);
  const terminalContextPollPending = useRef(false);
  useEffect(() => {
    if (!info) return;
    let current = true;
    const timer = setInterval(() => {
      if (terminalContextPollPending.current) return;
      terminalContextPollPending.current = true;
      void api<Record<string, TerminalContext>>("terminal_contexts")
        .then((contexts) => {
          if (!current) return;
          const directories = observeTerminalContexts(contexts);
          void cliIntegrations.observe(contexts);
          agentUsage.observe(contexts);
          setSession((state) =>
            state ? updateDirectories(state, directories) : state,
          );
        })
        .catch(() => {})
        .finally(() => {
          terminalContextPollPending.current = false;
        });
    }, 1000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [info, cliIntegrations.observe, agentUsage.observe]);
  useEffect(() => {
    if (!info) return;
    let current = true;
    const quit = async () => {
      if (closing.current || fileOperationBusy.current || updater.busy.current)
        return;
      closing.current = true;
      let release: ReleaseClosePreparation | null = null;
      let destroyed = false;
      try {
        release = await prepareClose();
        if (!release) return;
        await getCurrentWindow().destroy();
        destroyed = true;
      } catch (error) {
        setError(
          t("Could not close the window: {error}", {
            error: errorMessage(error),
          }),
        );
      } finally {
        if (!destroyed && release) {
          await release().catch((error) => setError(errorMessage(error)));
        }
        if (!destroyed) closing.current = false;
      }
    };
    const closed = getCurrentWindow().onCloseRequested(async (event) => {
      event.preventDefault();
      if (info.platform === "windows") await quit();
      else {
        await api("hide_main_window").catch((error) =>
          setError(errorMessage(error)),
        );
      }
    });
    const unlisten = listen("lomi-quit-requested", quit);
    void unlisten
      .then((stop) => {
        if (!current) stop();
      })
      .catch((error) => setError(errorMessage(error)));
    return () => {
      current = false;
      void unlisten.then((stop) => stop()).catch(() => {});
      void closed.then((stop) => stop()).catch(() => {});
    };
  }, [info]);
  useEffect(() => {
    if (!info) return;
    let current = true;
    let target: HTMLElement | null = null;
    let explorer: HTMLElement | null = null;
    let chat: HTMLElement | null = null;
    const leaveChat = () => {
      chat?.dispatchEvent(
        new CustomEvent("thread-file-drag", { detail: { type: "leave" } }),
      );
      chat = null;
    };
    const leaveExplorer = () => {
      explorer?.dispatchEvent(
        new CustomEvent("explorer-file-drag", { detail: { type: "leave" } }),
      );
      explorer = null;
    };
    const unlisten = getCurrentWebviewWindow().onDragDropEvent(
      ({ payload }) => {
        if (!current) return;
        target?.classList.remove("drop-target");
        if (payload.type === "leave") {
          leaveExplorer();
          leaveChat();
          target = null;
          return;
        }
        const position = nativePositionToClient(
          payload.position,
          info.platform,
        );
        const nextExplorer =
          document
            .elementFromPoint(position.x, position.y)
            ?.closest<HTMLElement>("[data-explorer-root]") ?? null;
        if (explorer !== nextExplorer) leaveExplorer();
        explorer = nextExplorer;
        if (explorer) {
          target = null;
          explorer.dispatchEvent(
            new CustomEvent("explorer-file-drag", {
              detail: { ...payload, position },
            }),
          );
          if (payload.type === "drop") explorer = null;
          return;
        }
        const nextChat =
          document
            .elementFromPoint(position.x, position.y)
            ?.closest<HTMLElement>(".thread-pane") ?? null;
        if (chat !== nextChat) leaveChat();
        chat = nextChat;
        if (chat) {
          target = null;
          const drop = payload.type === "drop";
          chat.dispatchEvent(
            new CustomEvent("thread-file-drag", {
              detail: {
                type: drop ? "drop" : "over",
                paths: drop ? payload.paths : [],
              },
            }),
          );
          if (drop) chat = null;
          return;
        }
        target = terminalAt(position.x, position.y);
        if (payload.type === "drop") {
          void dropPaths(target, payload.paths, setError);
          target = null;
        } else target?.classList.add("drop-target");
      },
    );
    void unlisten
      .then((stop) => {
        if (!current) stop();
      })
      .catch((error) => setError(errorMessage(error)));
    return () => {
      current = false;
      target?.classList.remove("drop-target");
      leaveExplorer();
      leaveChat();
      void unlisten.then((stop) => stop()).catch(() => {});
    };
  }, [info]);
  useEffect(() => {
    if (!native) return;
    void getCurrentWindow()
      .setTitle(
        selected
          ? `${basename(selected.project.path)} — ${selected.workspace.name} — Lomi`
          : "Lomi",
      )
      .catch(() => {});
  }, [selected?.project.path, selected?.workspace.name]);

  const change = (transform: (state: Session) => Session, animate = false) =>
    setSession((state) => (state ? transform(state) : state), animate);
  const sharedHostPaneOwnership = (workspaceId: string, paneId: string) => {
    if (
      !sharedHostBackend ||
      isAgentTerminal(paneId) ||
      localPanelIds.has(paneId)
    )
      return { kind: "local" as const };
    const view = sharedHostView.current;
    if (!view || view.workspaceId !== workspaceId)
      return {
        kind: "pending" as const,
        reason: t("The shared workspace is still loading. Try again shortly."),
      };
    const alias = view.aliases.find(
      (candidate) => candidate.desktopPaneId === paneId,
    );
    if (!alias)
      return {
        kind: "pending" as const,
        reason: t(
          "The shared terminal is still connecting. Try again shortly.",
        ),
      };
    const location = sharedHostPaneLocation(view.state, alias.hostPaneId);
    if (!location)
      return {
        kind: "pending" as const,
        reason: t(
          "The shared terminal layout is refreshing. Try again shortly.",
        ),
      };
    return { kind: "host" as const, alias, location };
  };
  const sharedHostPaneMoveGate = (
    workspaceId: string,
    sourcePaneId: string,
    targetPaneId: string,
    side: TabDropSide,
  ): boolean | string => {
    const source = sharedHostPaneOwnership(workspaceId, sourcePaneId);
    if (source.kind === "local") return true;
    if (source.kind === "pending") return source.reason;
    if (sourcePaneId === targetPaneId) return t("Choose a different terminal.");
    if (side === "top" || side === "bottom")
      return t(
        "Shared terminal moves currently support horizontal splits only.",
      );
    const target = sharedHostPaneOwnership(workspaceId, targetPaneId);
    if (target.kind === "pending") return target.reason;
    if (target.kind !== "host")
      return t(
        "Shared terminals can move only beside another shared terminal.",
      );
    return true;
  };
  const moveSharedHostPane = async (
    workspaceId: string,
    rootPath: string,
    sourcePaneId: string,
    targetPaneId: string,
    side: TabDropSide,
  ) => {
    if (!sharedHostBackend)
      throw new Error(
        t("Shared terminal operations are unavailable in this build."),
      );
    const gate = sharedHostPaneMoveGate(
      workspaceId,
      sourcePaneId,
      targetPaneId,
      side,
    );
    if (gate !== true)
      throw new Error(
        typeof gate === "string"
          ? gate
          : t("This terminal move is unavailable."),
      );
    if (side === "top" || side === "bottom")
      throw new Error(
        t("Shared terminal moves currently support horizontal splits only."),
      );
    if (sharedHostMutation.current)
      throw new Error(
        t("A shared workspace change is already being confirmed."),
      );
    sharedHostMutation.current = workspaceId;
    sharedHostDeferredState.current = undefined;
    let latest: SharedHostWorkspaceState | undefined;
    let deferred: SharedHostWorkspaceState | undefined;
    let failure: unknown;
    try {
      const initial = await sharedWorkspaceState(workspaceId);
      const aliases = await sharedHostTerminalAliases(workspaceId);
      const sourceAlias = aliases.find(
        (candidate) => candidate.desktopPaneId === sourcePaneId,
      );
      const targetAlias = aliases.find(
        (candidate) => candidate.desktopPaneId === targetPaneId,
      );
      if (!sourceAlias || !targetAlias)
        throw new Error(t("The shared terminal move could not be resolved."));
      const source = sharedHostPaneLocation(initial, sourceAlias.hostPaneId);
      const target = sharedHostPaneLocation(initial, targetAlias.hostPaneId);
      if (!source || !target)
        throw new Error(
          t("The shared terminal layout changed. Try the move again."),
        );
      const placement = side === "left" ? "before" : "after";
      const operationId = await sharedHostOperationId(
        workspaceId,
        sourceAlias.hostPaneId,
        source.tabId,
        target.tabId,
        targetAlias.hostPaneId,
        placement,
        initial.domainRevision,
      );
      const mutation = {
        operationId,
        context: initial.context,
        expectedRevision: initial.domainRevision,
      };
      let receipt:
        | {
            operationId: string;
            originalMethod: string;
            workspaceId: string;
            state: string;
            effect: string;
          }
        | undefined;
      let requestError: unknown;
      try {
        receipt = await sharedHostRpc({
          method: "terminal.move",
          params: {
            mutation,
            paneId: sourceAlias.hostPaneId,
            sourceTabId: source.tabId,
            targetTabId: target.tabId,
            targetPaneId: targetAlias.hostPaneId,
            placement,
          },
        });
      } catch (error) {
        requestError = error;
      }
      const isCommitted = (candidate: typeof receipt) =>
        candidate?.operationId === operationId &&
        candidate.originalMethod === "terminal.move" &&
        candidate.workspaceId === initial.context.workspaceId &&
        candidate.state === "succeeded" &&
        candidate.effect === "committed";
      if (!isCommitted(receipt)) {
        try {
          receipt = await sharedHostRpc({
            method: "operation.status",
            params: { context: initial.context, operationId },
          });
        } catch {
          // Inspect below. Never replay a move whose reply was lost.
        }
      }
      const receiptConfirmed = isCommitted(receipt);
      latest = await sharedWorkspaceState(workspaceId);
      const requestedMoveIsPresent = sharedHostMoveMatches(
        latest,
        sourceAlias.hostPaneId,
        target.tabId,
        targetAlias.hostPaneId,
        placement,
      );
      if (!receiptConfirmed && !requestedMoveIsPresent)
        throw (
          requestError ??
          new Error(
            t(
              "The shared terminal move could not be confirmed. The layout was refreshed and the move was not retried.",
            ),
          )
        );
    } catch (error) {
      failure = error;
      if (!latest)
        latest = await sharedWorkspaceState(workspaceId).catch(() => undefined);
    } finally {
      const pendingState = sharedHostDeferredState.current as
        { workspaceId: string; state: SharedHostWorkspaceState } | undefined;
      deferred =
        pendingState?.workspaceId === workspaceId
          ? pendingState.state
          : undefined;
      if (sharedHostMutation.current === workspaceId)
        sharedHostMutation.current = undefined;
      sharedHostDeferredState.current = undefined;
    }
    const refreshed = await sharedWorkspaceState(workspaceId).catch(
      () => undefined,
    );
    const states = [latest, deferred, refreshed].filter(
      (state): state is SharedHostWorkspaceState => !!state,
    );
    const stateToApply = states.reduce<SharedHostWorkspaceState | undefined>(
      (current, candidate) => {
        if (!current) return candidate;
        if (
          current.context.runtimeId === candidate.context.runtimeId &&
          current.context.workspaceEpoch === candidate.context.workspaceEpoch
        )
          return BigInt(candidate.domainRevision) >
            BigInt(current.domainRevision)
            ? candidate
            : current;
        return candidate;
      },
      undefined,
    );
    if (stateToApply)
      await applySharedHostWorkspaceState(
        workspaceId,
        rootPath,
        stateToApply,
      ).catch((error) => {
        if (!failure) failure = error;
      });
    if (failure) throw failure;
  };
  const renameSharedHostTab = async (
    workspaceId: string,
    rootPath: string,
    desktopTabId: string,
    name: string,
  ) => {
    if (!sharedHostBackend)
      throw new Error(
        t("Shared terminal operations are unavailable in this build."),
      );
    const view = sharedHostView.current;
    if (!view || view.workspaceId !== workspaceId)
      throw new Error(
        t("The shared workspace is still loading. Try again shortly."),
      );
    const tabAlias = view.aliases.find(
      (alias) => alias.desktopTabId === desktopTabId,
    );
    if (!tabAlias)
      throw new Error(
        t("The shared terminal tab is still connecting. Try again shortly."),
      );
    if (sharedHostMutation.current)
      throw new Error(
        t("A shared workspace change is already being confirmed."),
      );
    sharedHostMutation.current = workspaceId;
    sharedHostDeferredState.current = undefined;
    let latest: SharedHostWorkspaceState | undefined;
    let deferred: SharedHostWorkspaceState | undefined;
    let failure: unknown;
    try {
      const initial = await sharedWorkspaceState(workspaceId);
      const tabLocation = sharedHostPaneLocation(initial, tabAlias.hostPaneId);
      if (!tabLocation)
        throw new Error(t("The shared terminal tab no longer exists."));
      const currentTab = initial.tabs.find(
        (candidate) => candidate.tabId === tabLocation.tabId,
      );
      if (!currentTab)
        throw new Error(t("The shared terminal tab no longer exists."));
      const operationId = await sharedHostOperationId(
        workspaceId,
        tabLocation.tabId,
        "rename",
        name,
        initial.domainRevision,
      );
      const mutation = {
        operationId,
        context: initial.context,
        expectedRevision: initial.domainRevision,
      };
      let receipt:
        | {
            operationId: string;
            originalMethod: string;
            workspaceId: string;
            state: string;
            effect: string;
          }
        | undefined;
      let requestError: unknown;
      try {
        receipt = await sharedHostRpc({
          method: "terminal.rename",
          params: { mutation, tabId: tabLocation.tabId, name },
        });
      } catch (error) {
        requestError = error;
      }
      const isCommitted = (candidate: typeof receipt) =>
        candidate?.operationId === operationId &&
        candidate.originalMethod === "terminal.rename" &&
        candidate.workspaceId === initial.context.workspaceId &&
        candidate.state === "succeeded" &&
        candidate.effect === "committed";
      if (!isCommitted(receipt)) {
        try {
          receipt = await sharedHostRpc({
            method: "operation.status",
            params: { context: initial.context, operationId },
          });
        } catch {
          // Inspect below. Never replay a rename whose reply was lost.
        }
      }
      const receiptConfirmed = isCommitted(receipt);
      latest = await sharedWorkspaceState(workspaceId);
      const renamed = latest.tabs.some(
        (candidate) =>
          candidate.tabId === tabLocation.tabId && candidate.name === name,
      );
      if (!receiptConfirmed && !renamed)
        throw (
          requestError ??
          new Error(
            t(
              "The shared tab rename could not be confirmed. The layout was refreshed and the rename was not retried.",
            ),
          )
        );
    } catch (error) {
      failure = error;
      if (!latest)
        latest = await sharedWorkspaceState(workspaceId).catch(() => undefined);
    } finally {
      const pendingState = sharedHostDeferredState.current as
        { workspaceId: string; state: SharedHostWorkspaceState } | undefined;
      deferred =
        pendingState?.workspaceId === workspaceId
          ? pendingState.state
          : undefined;
      if (sharedHostMutation.current === workspaceId)
        sharedHostMutation.current = undefined;
      sharedHostDeferredState.current = undefined;
    }
    const refreshed = await sharedWorkspaceState(workspaceId).catch(
      () => undefined,
    );
    const states = [latest, deferred, refreshed].filter(
      (state): state is SharedHostWorkspaceState => !!state,
    );
    const stateToApply = states.reduce<SharedHostWorkspaceState | undefined>(
      (current, candidate) => {
        if (!current) return candidate;
        if (
          current.context.runtimeId === candidate.context.runtimeId &&
          current.context.workspaceEpoch === candidate.context.workspaceEpoch
        )
          return BigInt(candidate.domainRevision) >
            BigInt(current.domainRevision)
            ? candidate
            : current;
        return candidate;
      },
      undefined,
    );
    if (stateToApply)
      await applySharedHostWorkspaceState(
        workspaceId,
        rootPath,
        stateToApply,
      ).catch((error) => {
        if (!failure) failure = error;
      });
    if (failure) throw failure;
  };
  const addTab = (cwd?: string) =>
    change((state) => {
      const selection = active(state);
      if (!selection) return state;
      const { project, workspace, tab } = selection;
      const added = newTab(
        cwd ?? project.path,
        info?.platform !== "windows" && tab.type === "terminal"
          ? tab.profileId
          : defaultProfileId,
        t("Terminal {number}", { number: workspace.tabs.length + 1 }),
      );
      const addedPane = panes(added.layout)[0];
      if (sharedHostBackend && addedPane)
        stageSharedHostCreate(addedPane.id, { kind: "create" });
      return updateWorkspace(state, workspace.id, (workspace) => ({
        ...workspace,
        tabs: [...workspace.tabs, added],
        activeTabId: added.id,
      }));
    });
  // Opens a visible terminal tab and types the command once its shell runs.
  const runInNewTab = (command: string) => {
    if (!selected) throw new Error(t("Open a project to run this command."));
    const { project, workspace, tab } = selected;
    const added = newTab(
      project.path,
      info?.platform !== "windows" && tab.type === "terminal"
        ? tab.profileId
        : defaultProfileId,
      t("Terminal {number}", { number: workspace.tabs.length + 1 }),
    );
    const paneId = panes(added.layout)[0].id;
    if (sharedHostBackend) stageSharedHostCreate(paneId, { kind: "create" });
    change((state) =>
      updateWorkspace(state, workspace.id, (current) => ({
        ...current,
        tabs: [...current.tabs, added],
        activeTabId: added.id,
      })),
    );
    void (async () => {
      for (let waited = 0; waited < 20_000; waited += 50) {
        const runtime = runningTerminal(paneId);
        if (runtime?.getSnapshot().status === "running")
          return runtime.execute(command);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      setError(t("The terminal could not start the command."));
    })();
  };
  const changeThread = (
    id: string,
    patch: Parameters<typeof updateThread>[2],
  ) => change((state) => updateThread(state, id, patch));
  const addChat = () =>
    change((state) => {
      const selection = active(state);
      if (!selection) return state;
      const added = newThreadTab();
      return updateWorkspace(state, selection.workspace.id, (workspace) => ({
        ...workspace,
        tabs: [...workspace.tabs, added],
        activeTabId: added.id,
      }));
    });
  const closeTab = async (id: string, action: TabCloseAction = "close") => {
    const state = currentSession.current;
    if (!state) return;
    const selection = active(state);
    if (!selection) return;
    const { project, workspace } = selection;
    const tab = workspace.tabs.find((tab) => tab.id === id);
    if (!tab) return;
    const modified = new Set(
      workspace.tabs
        .filter(
          (tab) =>
            filesInTab(tab).some((file) => loadedEditor(file)?.dirty) ||
            (tab.type === "terminal"
              ? layoutPanes(tab.layout).some((p) => pluginHost.isDirty(p.id))
              : pluginHost.isDirty(tab.id)),
        )
        .map((tab) => tab.id),
    );
    const ids = new Set(
      tabsToClose(workspace.tabs, id, action, modified).map((tab) => tab.id),
    );
    const fileIds = new Set(
      workspace.tabs
        .filter((tab) => ids.has(tab.id))
        .flatMap((tab) =>
          tab.type === "terminal"
            ? layoutPanes(tab.layout).map((p) => p.id)
            : [tab.id],
        ),
    );
    if (
      !ids.size ||
      !(await closeGuard.confirm(
        fileIds,
        workspace.tabs.flatMap((tab) =>
          ids.has(tab.id) && tab.type === "terminal"
            ? panes(tab.layout).map((pane) => pane.id)
            : [],
        ),
      ))
    )
      return;

    if (!(await prepareAndroidRemoval(fileIds))) return;
    const current = currentSession.current?.projects
      .find((candidate) => candidate.id === project.id)
      ?.workspaces.find((candidate) => candidate.id === workspace.id);
    if (!current) return;
    closeWorkspaceTerminals(
      current.tabs.flatMap((tab) =>
        ids.has(tab.id) && tab.type === "terminal"
          ? panes(tab.layout).map((pane) => pane.id)
          : [],
      ),
      workspace.id,
    );
    for (const tab of current.tabs)
      if (ids.has(tab.id) && tab.type === "thread") deleteDraft(tab.id);
    change((state) =>
      updateWorkspace(state, workspace.id, (workspace) =>
        removeTabs(
          workspace,
          ids,
          project.path,
          info?.platform !== "windows" && tab.type === "terminal"
            ? tab.profileId
            : defaultProfileId,
        ),
      ),
    );
  };
  const openSettings = () => {
    setProjectMenuOpen(false);
    void api("open_settings").catch((error) => setError(errorMessage(error)));
  };
  const closeSettings = settings.close;
  const previousSettingsActive = useRef(settings.active);
  useLayoutEffect(() => {
    const returning = previousSettingsActive.current && !settings.active;
    previousSettingsActive.current = settings.active;
    window.dispatchEvent(new Event("resize"));
    if (settings.active) {
      setProjectMenuOpen(false);
      setDocking(null);
      return;
    }
    if (!returning) return;
    const frame = requestAnimationFrame(() => {
      if (document.querySelector("dialog[open]")) return;
      // Tablist arrow navigation deliberately keeps focus on the chosen tab.
      if (
        document.activeElement instanceof HTMLElement &&
        document.activeElement.matches('[role="tab"][aria-selected="true"]') &&
        document.activeElement.getClientRects().length
      )
        return;
      const selection =
        currentSession.current && active(currentSession.current);
      const panel = selection && activePanel(selection.tab);
      const stage = terminalStage.current;
      const id = panel && CSS.escape(panel.id);
      const container =
        selection?.tab.type === "terminal" && id
          ? stage?.querySelector<HTMLElement>(
              `[data-pane-id="${id}"], [data-file-pane-id="${id}"], [data-browser-pane-id="${id}"], [data-android-pane-id="${id}"], [data-plugin-pane-id="${id}"]`,
            )
          : stage;
      const target = [
        ...(container?.querySelectorAll<HTMLElement>(
          '.terminal-overview, .xterm-helper-textarea, .cm-content, [data-android-input], [data-plugin-focus], .browser-toolbar input[aria-label="Web address"]',
        ) ?? []),
      ].find((element) => element.getClientRects().length);
      (
        target ??
        document.querySelector<HTMLElement>(
          '[role="tab"][aria-selected="true"], .welcome-buttons .button',
        )
      )?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [
    settings.active,
    settings.requestRevision,
    info,
    preferences.ready,
    terminalPreferences.ready,
  ]);
  useEffect(() => {
    if (!session || !info || !preferences.ready || !terminalPreferences.ready)
      return;
    const execute = (action: ActionId) => {
      const selected = currentSelection();
      const panel = selected && activePanel(selected.tab);
      if (isZoomAction(action)) {
        void changeWindowZoom(action).catch((error) =>
          setError(errorMessage(error)),
        );
        return;
      }
      if (action === "runCommand") {
        if (settings.activeRef.current) return;
        document
          .querySelector<HTMLButtonElement>(
            ".terminal-pane.is-active .composer-run:not(:disabled)",
          )
          ?.click();
        return;
      }
      if (action === "commandPicker") {
        setCommandPicker(true);
        return;
      }
      setProjectMenuOpen(false);
      if (action === "openSettings") {
        openSettings();
        return;
      }
      if (settings.activeRef.current) {
        if (action === "closeTab" || action === "closeTerminal")
          closeSettings();
        else if (
          (action === "nextTab" || action === "previousTab") &&
          selected
        ) {
          const target =
            action === "nextTab"
              ? selected.workspace.tabs[0]
              : selected.workspace.tabs.at(-1)!;
          settings.leave();
          change((state) =>
            updateWorkspace(state, selected.workspace.id, (workspace) => ({
              ...workspace,
              activeTabId: target.id,
            })),
          );
        } else if (action === "newTab" && selected) {
          settings.leave();
          addTab();
        }
        return;
      }
      if (action === "toggleWorkspaces") {
        change((state) => toggleSidebar(state, "workspaces"));
        return;
      }
      const shown = remoteShell.current;
      if (shown) {
        // Terminal actions become Host mutations; chat and preview tabs stay on this device.
        const side = remotePanelsShell.current;
        const tab = side.active ? undefined : selected?.tab;
        const paneId = tab?.type === "terminal" ? tab.activePaneId : undefined;
        switch (action) {
          case "newTab":
            shown.actions.create();
            return;
          case "newChat":
            side.newChat();
            return;
          case "toggleExplorer":
            change((state) => toggleSidebar(state, "files"));
            return;
          case "toggleSourceControl":
            change((state) => toggleSidebar(state, "git"));
            return;
          case "newTerminal":
          case "splitVertical":
            if (paneId)
              shown.actions.split(
                paneId,
                action === "newTerminal" ? "horizontal" : "vertical",
              );
            return;
          case "closeTerminal":
            if (paneId) closeRemotePanes([paneId]);
            return;
          case "closeTab":
            if (side.active) side.close(side.active.id);
            else if (tab?.type === "terminal")
              closeRemotePanes(layoutPanes(tab.layout).map((pane) => pane.id));
            return;
          case "nextTab":
          case "previousTab": {
            const ids = [...(shown.workspace?.tabs ?? []), ...side.tabs].map(
              (tab) => tab.id,
            );
            const current = side.active?.id ?? selected?.tab.id;
            if (!current || ids.length < 2) return;
            const index =
              (ids.indexOf(current) +
                (action === "previousTab" ? -1 : 1) +
                ids.length) %
              ids.length;
            selectRemoteTab(ids[index]);
            return;
          }
          case "terminalOverview":
          case "searchTerminal":
          case "commandInput":
          case "commandBlocks":
          case "copyTerminal":
          case "pasteTerminal":
            break;
          default:
            return;
        }
      }
      if (!selected) return;
      const { workspace, tab } = selected;
      const sidebar = workspace.pluginSidebars?.find(
        (panel) => panel.id === pluginHost.context.activePanelId,
      );
      if (sidebar && action === "closeTerminal") {
        void (async () => {
          if (await closeGuard.confirm(new Set([sidebar.id]), []))
            change((state) =>
              updateWorkspace(state, workspace.id, (w) => ({
                ...w,
                pluginSidebars: w.pluginSidebars?.filter(
                  (panel) => panel.id !== sidebar.id,
                ),
              })),
            );
        })();
        return;
      }
      const runtime =
        panel?.type === "terminal" ? runningTerminal(panel.id) : undefined;
      switch (action) {
        case "movePanel":
        case "dockTab": {
          const target =
            action === "movePanel"
              ? tab.type === "terminal"
                ? layoutPanes(tab.layout).find((p) => p.id !== tab.activePaneId)
                    ?.id
                : undefined
              : workspace.tabs.find((t) => isPanelTab(t) && t.id !== tab.id)
                  ?.id;
          if (!target || !isPanelTab(tab)) {
            setError(t("There is no compatible docking target."));
            break;
          }
          setDocking({ mode: action, target, side: "right" });
          break;
        }
        case "terminalOverview":
          setTerminalOverview((shown) => !shown);
          break;
        case "saveFile":
          if (panel?.type === "file") {
            const document = loadedEditor(panel);
            void document
              ?.save()
              .catch((error) => document.reportError(errorMessage(error)));
          }
          break;
        case "findFile":
        case "goToLine":
        case "toggleWordWrap":
          if (panel?.type === "file") loadedEditor(panel)?.command(action);
          break;
        case "newTerminal":
        case "splitVertical": {
          if (tab.type !== "terminal") break;
          split(action === "newTerminal" ? "horizontal" : "vertical");
          break;
        }
        case "closeTerminal":
          if (tab.type === "terminal") closePane(tab.activePaneId);
          else closeTab(tab.id);
          break;
        case "searchTerminal":
          runtime?.toggleView("searchOpen");
          break;
        case "commandInput":
          runtime?.toggleView("composerOpen");
          break;
        case "commandBlocks":
          runtime?.toggleView("blocksOpen");
          break;
        case "copyTerminal":
          void runtime?.copy();
          break;
        case "pasteTerminal":
          void runtime?.pasteClipboard();
          break;
        case "changeEnvironment":
          changeEnvironment();
          break;
        case "newTab":
          addTab();
          break;
        case "newChat":
          addChat();
          break;
        case "focusChat":
        case "chatModelPicker":
          // The thread pane handles the command (see ThreadPane.tsx).
          if (panel?.type === "thread")
            document
              .querySelector(`[data-thread-tab-id="${panel.id}"]`)
              ?.dispatchEvent(
                new CustomEvent("thread-command", { detail: action }),
              );
          break;
        case "closeTab":
          closeTab(tab.id);
          break;
        case "toggleExplorer":
          change((state) => toggleSidebar(state, "files"));
          break;
        case "toggleSourceControl":
          change((state) => toggleSidebar(state, "git"));
          break;
        case "nextTab":
        case "previousTab": {
          // Settings is a dialog, not a tab, so cycling covers workspace tabs only.
          const ids = workspace.tabs.map((tab) => tab.id);
          const index =
            (ids.indexOf(tab.id) +
              (action === "previousTab" ? -1 : 1) +
              ids.length) %
            ids.length;
          change((state) =>
            updateWorkspace(state, workspace.id, (workspace) => ({
              ...workspace,
              activeTabId: ids[index],
            })),
          );
          break;
        }
      }
    };
    executeBuiltin.current = execute;
    const keyboard = (event: KeyboardEvent) => {
      const selected = currentSelection();
      const panel = selected && activePanel(selected.tab);
      const inEditor =
        event.target instanceof Element &&
        !!event.target.closest(".file-editor");
      const explorerFileShortcut =
        event.target instanceof Element &&
        !!event.target.closest(
          ".explorer-panel .tree-row, .explorer-panel .project-tree-heading",
        ) &&
        !isTextInput(event.target) &&
        !event.altKey &&
        !event.shiftKey &&
        (((macOS
          ? event.metaKey && !event.ctrlKey
          : event.ctrlKey && !event.metaKey) &&
          ["c", "d", "v", "x"].includes(event.key.toLowerCase())) ||
          (event.key === "F2" && !event.ctrlKey && !event.metaKey));
      if (explorerFileShortcut) return;
      const action = actionForEvent(event, bindings);
      const settingsAction =
        settings.activeRef.current &&
        [
          "closeTerminal",
          "closeTab",
          "nextTab",
          "previousTab",
          "openSettings",
          "newTab",
          "commandPicker",
        ].includes(action ?? "");
      if (
        event.defaultPrevented ||
        (event.target instanceof Element &&
          event.target.closest(".shortcut-recorder.recording")) ||
        // The Settings sheet keeps its own shortcut handling (close, leave).
        document.querySelector("dialog[open]:not(.settings-dialog)") ||
        (event.target instanceof Element &&
          event.target.closest(
            ".tab-context-menu, .editor-status-menu, .sidebar-context-menu, .markdown-preview-menu, .explorer-context-menu, .notification-center",
          )) ||
        (isTextInput(event.target) &&
          !(
            event.target instanceof Element &&
            event.target.closest("[data-android-input]")
          ) &&
          !action?.includes(".") &&
          !inEditor &&
          !settingsAction &&
          // Dictation mostly targets the chat composer, a contenteditable.
          action !== "toggleDictation" &&
          !(
            action === "terminalOverview" &&
            event.target instanceof Element &&
            event.target.closest(".terminal-pane")
          ))
      )
        return;
      if (
        settings.activeRef.current &&
        !settingsAction &&
        !action?.includes(".") &&
        !isZoomAction(action)
      )
        return;
      if (!action || action === "runCommand" || isZoomAction(action)) return;
      if (action.includes(".")) {
        const entry = pluginHost.catalog.entries.find(
          (e) =>
            e.enabled &&
            e.manifest?.contributes?.commands?.some((c) => c.id === action),
        );
        const command = entry?.manifest?.contributes?.commands?.find(
          (c) => c.id === action,
        );
        if (
          !entry ||
          !command ||
          !commandAvailable(
            command.context,
            pluginHost.context,
            isTextInput(event.target),
          )
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat)
          void pluginHost
            .execute(action, isTextInput(event.target))
            .catch((error) => setError(errorMessage(error)));
        return;
      }

      if (
        action === "terminalOverview" &&
        (selected?.tab.type !== "terminal" ||
          !panes(selected.tab.layout).length)
      )
        return;
      const editorAction = [
        "saveFile",
        "findFile",
        "goToLine",
        "toggleWordWrap",
      ].includes(action);
      if (editorAction && panel?.type !== "file") return;
      // Mod-d in an editor selects the next occurrence, as in VS Code.
      if (
        action === "newTerminal" &&
        inEditor &&
        event.code === "KeyD" &&
        !event.shiftKey &&
        !event.altKey
      )
        return;
      // Chat-only shortcuts must not swallow editor keys such as Mod-Shift-k.
      if ((action === "focusChat" || action === "chatModelPicker") && inEditor)
        return;
      if (
        ["newTerminal", "splitVertical"].includes(action) &&
        selected?.tab.type !== "terminal"
      )
        return;
      if (
        panel?.type !== "terminal" &&
        [
          "searchTerminal",
          "commandInput",
          "commandBlocks",
          "copyTerminal",
          "pasteTerminal",
          "changeEnvironment",
        ].includes(action)
      )
        return;
      if (
        !selected &&
        !remoteShell.current &&
        !settingsAction &&
        action !== "commandPicker" &&
        action !== "openSettings" &&
        action !== "toggleWorkspaces"
      )
        return;
      if (
        action === "toggleSourceControl" &&
        remoteShell.current &&
        !remotePanelsShell.current.hasGit
      )
        return;
      if (
        (action === "copyTerminal" || action === "pasteTerminal") &&
        !(
          event.target instanceof Element &&
          event.target.classList.contains("xterm-helper-textarea")
        )
      )
        return;
      // Capture application shortcuts before xterm can forward them to the PTY.
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (action === "toggleDictation")
        return dictationShortcut(event.code, dictationTarget);
      execute(action);
    };
    window.addEventListener("keydown", keyboard, true);
    return () => window.removeEventListener("keydown", keyboard, true);
  });

  if (!native)
    return (
      <div className="app-shell browser-preview">
        <header className="titlebar">
          <Folder size={16} />
          <span>Lomi</span>
        </header>
        <main className="empty-message">
          <Terminal size={28} />
          <h1>{t("Your development workspace")}</h1>
          <p>
            {t("Open the desktop app to use local projects and terminals.")}
          </p>
        </main>
      </div>
    );
  if (!session || !info || !preferences.ready || !terminalPreferences.ready)
    return (
      <div className="app-shell">
        {error && (
          <header className="titlebar">
            <span>Lomi</span>
            <TitlebarAccount
              onError={setError}
              onOpenSettings={() =>
                void api("open_settings").catch((reason) =>
                  setError(errorMessage(reason)),
                )
              }
            />
          </header>
        )}
        <main className="empty-message">
          <Layers size={28} />
          <h1>Lomi</h1>
          <p>
            {error
              ? t(
                  "Could not restore your workspace. See Notifications for details.",
                )
              : t("Restoring your workspace…")}
          </p>
          {error && (
            <button
              className="button"
              onClick={() => {
                bootstrap = undefined;
                window.location.reload();
              }}
            >
              {t("Try again")}
            </button>
          )}
        </main>
      </div>
    );
  const selectProject = async (
    path: string,
    {
      workspaceId,
      tabId,
      paneId,
      createFile = false,
      revealPane = false,
    }: {
      workspaceId?: string;
      tabId?: string;
      paneId?: string;
      createFile?: boolean;
      revealPane?: boolean;
    } = {},
  ) => {
    const selectionRevision = ++projectSelectionRevision.current;
    setProjectMenuOpen(false);
    try {
      // Open panels already belong to the loaded session. Select them in the
      // same event, so a directory lookup cannot override later navigation.
      const normalized =
        workspaceId && tabId && paneId
          ? path
          : await api<string>("validate_directory", { path });
      if (selectionRevision !== projectSelectionRevision.current) return;
      change((state) => {
        const found = state.projects.find(
          (project) => project.path === normalized,
        );
        if (workspaceId) {
          const workspace = found?.workspaces.find(
            (workspace) => workspace.id === workspaceId,
          );
          const targetTab = workspace?.tabs.find((tab) => tab.id === tabId);
          if (
            !found ||
            !workspace ||
            (tabId && !targetTab) ||
            (paneId &&
              (!targetTab ||
                !(
                  targetTab.type === "terminal"
                    ? layoutPanes(targetTab.layout)
                    : [targetTab]
                ).some((pane) => pane.id === paneId)))
          )
            return state;
          return {
            ...state,
            activeProjectId: found.id,
            projects: state.projects.map((project) =>
              project.id === found.id
                ? {
                    ...project,
                    activeWorkspaceId: workspaceId,
                    workspaces: project.workspaces.map((workspace) =>
                      workspace.id === workspaceId && tabId
                        ? {
                            ...workspace,
                            activeTabId: tabId,
                            tabs: workspace.tabs.map((tab) =>
                              tab.id === tabId &&
                              tab.type === "terminal" &&
                              paneId &&
                              layoutPanes(tab.layout).some(
                                (pane) => pane.id === paneId,
                              )
                                ? { ...tab, activePaneId: paneId }
                                : tab,
                            ),
                          }
                        : workspace,
                    ),
                  }
                : project,
            ),
          };
        }
        const added =
          found ??
          newProject(normalized, defaultProfileId, workMode() === "chat");
        if (!found) {
          const initialWorkspace = added.workspaces[0];
          const initialTab = initialWorkspace?.tabs[0];
          const initialPane =
            initialTab?.type === "terminal"
              ? panes(initialTab.layout)[0]
              : undefined;
          if (sharedHostBackend && initialPane)
            stageSharedHostCreate(initialPane.id, { kind: "create" });
        }
        const next = {
          ...state,
          projects: [
            added,
            ...state.projects.filter((project) => project.id !== added.id),
          ],
          activeProjectId: added.id,
        };
        if (!createFile) return next;
        const file = newFileTab(next);
        return updateWorkspace(next, added.activeWorkspaceId, (workspace) => ({
          ...workspace,
          tabs: found ? [...workspace.tabs, file] : [file],
          activeTabId: file.id,
        }));
      });
      const next = currentSession.current && active(currentSession.current);
      if (
        workspaceId &&
        next?.workspace.id === workspaceId &&
        (!tabId || next.tab.id === tabId) &&
        (!paneId || activePanel(next.tab)?.id === paneId)
      ) {
        settings.leave();
        setTerminalOverview(false);
        setPanelReveal(
          revealPane && tabId && paneId
            ? {
                workspaceId,
                tabId,
                paneId,
                revision: ++panelRevealRevision.current,
              }
            : undefined,
        );
      }
    } catch (error) {
      setError(errorMessage(error));
    }
  };
  const browse = async (
    intent: "project" | "workspace" | "file" = "project",
  ) => {
    if (folderPickerBusy.current) return;
    folderPickerBusy.current = true;
    setBrowsing(true);
    setProjectMenuOpen(false);
    try {
      const path = await open({
        directory: true,
        multiple: false,
        defaultPath: selected?.project.path ?? info.home,
        title:
          intent === "workspace"
            ? t("Choose workspace folder")
            : intent === "file"
              ? t("Choose a folder for your new file")
              : t("Open local folder"),
      });
      if (!path) return;
      if (intent === "workspace") {
        const normalized = await api<string>("validate_directory", { path });
        const count =
          currentSession.current?.projects.find(
            (project) => project.path === normalized,
          )?.workspaces.length ?? 0;
        setDialog({
          type: "name",
          title: t("New workspace"),
          initial: `${basename(normalized)}${count ? ` ${count + 1}` : ""}`,
          submit: (name) =>
            change((state) => {
              const next = addWorkspace(
                state,
                normalized,
                defaultProfileId,
                name,
              );
              const selection = active(next);
              if (selection?.tab.type === "terminal") {
                const pane = panes(selection.tab.layout)[0];
                if (sharedHostBackend && pane)
                  stageSharedHostCreate(pane.id, { kind: "create" });
              }
              return next;
            }),
        });
      } else await selectProject(path, { createFile: intent === "file" });
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      folderPickerBusy.current = false;
      setBrowsing(false);
    }
  };
  const projectPicker = (
    <ProjectSwitcher
      projects={session.projects}
      activeProjectId={session.activeProjectId}
      expanded={projectMenuOpen}
      onToggle={() => setProjectMenuOpen(!projectMenuOpen)}
      onClose={closeProjectMenu}
      onSelect={(path) => {
        setRemoteSelection(undefined);
        void selectProject(path);
      }}
      remoteRows={remoteWorkspaceRows}
      selectedRemote={remoteSelectedRow}
      onSelectRemote={(row) => {
        setProjectMenuOpen(false);
        setRemoteSelection({
          hostId: row.hostId,
          workspaceId: row.workspaceId,
        });
      }}
      onSource={(kind) => {
        setProjectMenuOpen(false);
        if (kind === "local") void browse();
        else setProjectSource(kind);
      }}
    />
  );
  const projectSourceDialog = projectSource && (
    <OpenProjectDialog
      kind={projectSource}
      home={info.home}
      currentProject={selected?.project.path}
      onOpen={(path) => void selectProject(path)}
      onClose={() => setProjectSource(null)}
    />
  );
  const notice = (
    <>
      <AgentControlStartup />
    </>
  );
  const settingsPanel = settings.mounted ? (
    <SettingsDialog open={settings.active} onClose={closeSettings}>
      <Suspense
        fallback={
          <div className="empty-message" role="status">
            {t("Opening settings…")}
          </div>
        }
      >
        <SettingsPanel
          active={settings.active}
          requestedPage={settings.page}
          requestRevision={settings.requestRevision}
          onClose={closeSettings}
          remoteAvailable={sharedHostBackend || remoteSignedIn}
          remoteHostAvailable={sharedHostBackend}
          remoteDisabledReason={
            sharedHostBackend || remoteSignedIn
              ? undefined
              : remoteClient
                ? t("Sign in to connect devices.")
                : native
                  ? t("Remote sharing requires the shared-host build.")
                  : t("Remote sharing requires the Lomi desktop app.")
          }
        />
      </Suspense>
    </SettingsDialog>
  ) : null;
  const sidebarOpen = (panel: SidebarPanel) =>
    session.sidebarSides[panel] === "left"
      ? session.sidebar === panel
      : session.rightSidebar === panel;
  const titlebarStyle = {
    "--left-sidebar-width": session.sidebar
      ? `${session.sidebarWidth}px`
      : undefined,
  } as CSSProperties;
  const workspaceSide = session.sidebarSides.workspaces;
  const workspaceWidthKey =
    workspaceSide === "left" ? "sidebarWidth" : "rightSidebarWidth";
  const deleteWorkspace = (workspace: Workspace) => {
    setDialog({
      type: "confirm",
      title: t("Delete workspace"),
      text: t(
        "Delete “{name}” and close all of its tabs? Files in its folder will remain on disk.",
        { name: workspace.name },
      ),
      submit: async () => {
        const current = () =>
          currentSession.current?.projects
            .flatMap((project) => project.workspaces)
            .find((candidate) => candidate.id === workspace.id);
        const target = current();
        const closeIds = new Set([
          ...(target?.pluginSidebars ?? []).map((panel) => panel.id),
          ...(target?.tabs ?? []).flatMap((tab) =>
            tab.type === "terminal"
              ? layoutPanes(tab.layout).map((p) => p.id)
              : [tab.id],
          ),
        ]);
        if (
          !target ||
          !(await closeGuard.confirm(
            closeIds,
            target.tabs.flatMap((tab) =>
              tab.type === "terminal"
                ? panes(tab.layout).map((pane) => pane.id)
                : [],
            ),
          ))
        )
          return;

        const androidIds = new Set(
          target.tabs.flatMap((tab) =>
            tab.type === "terminal"
              ? layoutPanes(tab.layout).map((pane) => pane.id)
              : [tab.id],
          ),
        );
        if (!(await prepareAndroidRemoval(androidIds))) return;
        // Closing it here unshares it on the next sharing refresh (R5).
        const remaining = current();
        if (!remaining) return;
        closeWorkspaceTerminals(
          remaining.tabs.flatMap((tab) =>
            tab.type === "terminal"
              ? panes(tab.layout).map((pane) => pane.id)
              : [],
          ),
          workspace.id,
        );
        change((state) => removeWorkspace(state, workspace.id));
      },
    });
  };
  const workspacePanel = sidebarOpen("workspaces") && (
    <Sidebar
      key="workspaces"
      side={workspaceSide}
      width={session[workspaceWidthKey]}
      label={t("Workspaces")}
      onResize={(width) =>
        change((state) => ({ ...state, [workspaceWidthKey]: width }))
      }
    >
      <Workspaces
        projects={session.projects}
        usage={workspaceUsage}
        remote={remoteWorkspaces}
        deviceName={remoteWorkspaces.pair?.pair?.me.name ?? localDeviceName}
        openOnHosts={openOnHosts}
        recentOnHost={recentOnHost}
        openOnHost={openOnHost}
        remoteRows={remoteWorkspaceRows}
        selectedRemote={remoteSelectedRow}
        onEnableRemote={
          remoteNeedsAccess
            ? () =>
                void api("open_settings", { page: "remote" }).catch((error) =>
                  setError(errorMessage(error)),
                )
            : undefined
        }
        remoteItems={remoteListItems}
        onRemoteItem={onRemoteItem}
        onSelectRemote={(row) =>
          setRemoteSelection({
            hostId: row.hostId,
            workspaceId: row.workspaceId,
          })
        }
        activeWorkspaceId={
          remoteSelectedRow ? undefined : selected?.workspace.id
        }
        activeRoot={selected?.project.path ?? ""}
        git={git}
        onAppearanceChange={(workspace, name, appearance) =>
          change((state) =>
            updateWorkspace(state, workspace.id, (current) => ({
              ...current,
              name,
              appearance,
            })),
          )
        }
        onSelect={(path, id, tabId, paneId) => {
          setRemoteSelection(undefined);
          void selectProject(path, { workspaceId: id, tabId, paneId });
        }}
        onReveal={(path, workspaceId, tabId, paneId) => {
          setRemoteSelection(undefined);
          void selectProject(path, {
            workspaceId,
            tabId,
            paneId,
            revealPane: true,
          });
        }}
        onNew={() => void browse("workspace")}
        onSource={setProjectSource}
        onRename={(workspace) =>
          setDialog({
            type: "name",
            title: t("Rename workspace"),
            initial: workspace.name,
            submit: (name) =>
              change((state) =>
                updateWorkspace(state, workspace.id, (workspace) => ({
                  ...workspace,
                  name,
                })),
              ),
          })
        }
        onDelete={deleteWorkspace}
        onRenameItem={(tabId, itemId, title) =>
          setDialog({
            type: "name",
            title: t("Rename"),
            initial: title,
            submit: (name) =>
              change((state) => renameTabItem(state, tabId, itemId, name)),
          })
        }
        onCloseItem={async (path, workspaceId, tabId, itemId) => {
          // closeTab and closePane act on the selection, so select the item first.
          await selectProject(path, { workspaceId, tabId, paneId: itemId });
          const state = currentSession.current;
          const tab = state && active(state)?.tab;
          if (tab?.id !== tabId) return;
          if (tab.type === "terminal") await closePane(itemId);
          else await closeTab(tabId);
        }}
      />
    </Sidebar>
  );
  const workspaceToggle = (
    <div className="status-panel-control" data-side={workspaceSide}>
      <SidebarToggle
        panel="workspaces"
        side={workspaceSide}
        active={sidebarOpen("workspaces")}
        title={shortcutTitle(t("Toggle workspaces"), bindings.toggleWorkspaces)}
        onToggle={() => change((state) => toggleSidebar(state, "workspaces"))}
        onMove={(side) =>
          change((state) => moveSidebar(state, "workspaces", side))
        }
      />
    </div>
  );
  if (!selected || remoteSelectedRow) {
    const remoteWorkspace = remoteSelectedRow ? remote.workspace : undefined;
    const remoteTab = remoteWorkspace?.tabs.find(
      (candidate) => candidate.id === remoteWorkspace.activeTabId,
    );
    const remoteHost = remoteSelectedRow
      ? remoteHosts.find((host) => host.id === remoteSelectedRow.hostId)
      : undefined;
    const remoteView = remote.view;
    const remoteSide = remoteSelectedRow ? remotePanels.active : undefined;
    const remoteTabs = remoteWorkspace
      ? [...remoteWorkspace.tabs, ...remotePanels.tabs]
      : [];
    const remoteActiveId = remoteSide?.id ?? remoteTab?.id;
    const remoteBackend = remotePanels.backend;
    const remoteRoot = remotePanels.root;
    const remoteGit = remotePanels.git;
    const remoteGitChanges = remoteGit.repositories.reduce(
      (sum, repository) => sum + repository.changes.length,
      0,
    );
    // Source Control paths are repository-relative; the preview takes workspace paths.
    const remoteRelative = (root: string, path: string) =>
      root === remoteRoot
        ? path
        : `${root.slice(remoteRoot.length + 1)}/${path}`;
    const openRemoteFile = (relative: string) =>
      void remotePanels
        .openFile(relative)
        .catch((error) => setError(errorMessage(error)));
    const remoteSidebars: SidebarPanel[] = !remoteSelectedRow
      ? []
      : remotePanels.hasGit
        ? ["files", "git"]
        : ["files"];
    const remoteNotices = remoteSelectedRow && (
      <>
        {remoteSelectedRow.pinMismatch && (
          <div className="remote-stage-notice" role="alert">
            <strong>{t("This Host's identity changed")}</strong>
            <span>
              {t(
                "Compare the new key with the “Host key” line of `lomiremote devices list` on the Host. Accept it only if they are identical.",
              )}
            </span>
            {remoteHost?.pinFingerprint && (
              <code>
                {t("Trusted key: {key}", { key: remoteHost.pinFingerprint })}
              </code>
            )}
            {remoteHost?.pendingFingerprint && (
              <code>
                {t("New key: {key}", { key: remoteHost.pendingFingerprint })}
              </code>
            )}
            <button
              className="button"
              disabled={!remoteHost?.pendingFingerprint}
              onClick={() =>
                remoteHost?.pendingFingerprint &&
                remote.actions.acceptHostKey(remoteHost.pendingFingerprint)
              }
            >
              {t("Accept new key")}
            </button>
          </div>
        )}
        {remoteView.code && (
          <RemoteApprovalOverlay
            code={remoteView.code}
            control={remoteView.control}
            hostName={remoteView.hostName}
          />
        )}
        <RemoteMessageToasts
          message={remote.message || undefined}
          limited={remoteView.limited}
          onDismiss={remote.actions.dismissMessage}
        />
        {remoteView.phase === "closed" && remoteWorkspace && (
          <div className="remote-stage-notice" role="status">
            {remoteView.reconnecting ? (
              t("Connection to the Host lost. Reconnecting…")
            ) : (
              <>
                {t("Connection to the Host closed.")}
                <button className="button" onClick={remote.actions.retry}>
                  {t("Try again")}
                </button>
              </>
            )}
          </div>
        )}
      </>
    );
    return (
      <HostContext.Provider value={hostContext}>
        <SlotProvider>
          <PluginFills />
          <div className="app-shell">
            <header
              className="titlebar"
              style={titlebarStyle}
              data-tauri-drag-region
            >
              {projectPicker}
              {remoteWorkspace && (
                <TabBar
                  key={remoteWorkspace.id}
                  stripRef={tabStrip}
                  tabs={remoteTabs}
                  usage={workspaceUsage}
                  activeTabId={remoteActiveId ?? ""}
                  remote={{ chat: remotePanels.canChat }}
                  settings={{
                    opened: false,
                    active: false,
                    onSelect: settings.select,
                    onClose: closeSettings,
                  }}
                  newTabTitle={shortcutTitle(
                    t("New terminal"),
                    bindings.newTab,
                  )}
                  onNew={remoteManage ? remote.actions.create : () => {}}
                  onNewChat={remotePanels.newChat}
                  onNewAndroid={() => {}}
                  onNewBrowser={() => {}}
                  onNewFile={() => {}}
                  onSelect={(id) => {
                    settings.leave();
                    selectRemoteTab(id);
                  }}
                  onClose={(id, action = "close") => {
                    const closing = tabsToClose(
                      remoteTabs,
                      id,
                      action,
                      new Set(),
                    );
                    for (const tab of closing)
                      if (remotePanels.isSideTab(tab.id))
                        remotePanels.close(tab.id);
                    closeRemotePanes(
                      closing
                        .flatMap((tab) =>
                          tab.type === "terminal"
                            ? layoutPanes(tab.layout)
                            : [],
                        )
                        .map((pane) => pane.id),
                    );
                  }}
                  mergeContainer={terminalLayout}
                  canMove={() =>
                    t("Shared terminal tab order cannot currently be changed.")
                  }
                  canMerge={(id, targetId) =>
                    remoteTabs.find((tab) => tab.id === id)?.type ===
                      "terminal" &&
                    remoteTabs.find((tab) => tab.id === targetId)?.type ===
                      "terminal"
                      ? true
                      : t("This shared terminal move is unavailable.")
                  }
                  onMove={() => {}}
                  onMerge={(id, targetId, side) =>
                    remoteManage &&
                    void remote.actions.merge(id, targetId, side)
                  }
                  onRename={(candidate) =>
                    remoteManage &&
                    candidate.type === "terminal" &&
                    setDialog({
                      type: "name",
                      title: t("Rename tab"),
                      initial: tabTitle(candidate),
                      submit: (name) =>
                        remote.actions.rename(candidate.id, name),
                    })
                  }
                />
              )}
              <div className="titlebar-space" data-tauri-drag-region />
              {remoteSelectedRow ? remoteUsage.bar : agentUsage.bar}
              <TitlebarAccount
                key="account"
                onError={setError}
                onOpenSettings={openSettings}
              />
              <WindowControls onError={setError} />
            </header>
            {notice}
            {settingsPanel}
            <div
              className="work-area"
              ref={workArea}
              data-settings-hidden={settings.active || undefined}
              inert={settings.active}
              aria-hidden={settings.active || undefined}
            >
              <ToastViewport />
              {workspacePanel}
              {remoteSidebars.filter(sidebarOpen).map((panel) => {
                const side = session.sidebarSides[panel];
                const widthKey =
                  side === "left" ? "sidebarWidth" : "rightSidebarWidth";
                return (
                  <Sidebar
                    key={panel}
                    side={side}
                    width={session[widthKey]}
                    label={
                      panel === "files" ? t("Explorer") : t("Source Control")
                    }
                    onResize={(width) =>
                      change((state) => ({ ...state, [widthKey]: width }))
                    }
                  >
                    {!remoteBackend ? (
                      <p className="sidebar-empty" role="status">
                        {t("Connecting to the Host…")}
                      </p>
                    ) : panel === "files" ? (
                      <BackendProvider value={remoteBackend}>
                        <Explorer
                          key={remoteRoot}
                          root={remoteRoot}
                          explorerOpenOnSingleClick={
                            preferences.explorerOpenOnSingleClick
                          }
                          onTerminal={() => {}}
                          onOpenFile={openRemoteFile}
                          repositories={remoteGit.repositories}
                          onRefreshGit={remoteGit.refresh}
                          onOpenCommit={(commit, root) =>
                            remotePanels.openCommit(
                              root,
                              commit.id,
                              `${commit.shortId} · ${commit.subject}`,
                            )
                          }
                          onOperation={(relative, operation) =>
                            remoteBackend.operate(relative, operation)
                          }
                          onError={setError}
                        />
                      </BackendProvider>
                    ) : (
                      <BackendProvider value={remoteBackend}>
                        <SourceControl
                          key={remoteRoot}
                          projectRoot={remoteRoot}
                          repositories={remoteGit.repositories}
                          state={sourceControlState}
                          errors={remoteGit.errors}
                          limited={remoteGit.limited}
                          loading={remoteGit.loading}
                          onRefresh={remoteGit.refresh}
                          onPull={(root) =>
                            remoteBackend.invoke("git_pull", { root })
                          }
                          onAction={(root, action) =>
                            remoteBackend.invoke("git_action", { root, action })
                          }
                          onDiff={remotePanels.openDiff}
                          onOpenCommit={(root, commit) =>
                            remotePanels.openCommit(
                              root,
                              commit.id,
                              `${commit.shortId} · ${commit.subject}`,
                            )
                          }
                          onOpenFile={(root, path) =>
                            openRemoteFile(remoteRelative(root, path))
                          }
                          onDiscard={async () => {}}
                          onError={setError}
                        />
                      </BackendProvider>
                    )}
                  </Sidebar>
                );
              })}
              {remoteSelectedRow ? (
                <main
                  className="terminal-stage"
                  ref={terminalStage}
                  data-desktop-panel-id={remoteSide?.id}
                  id={remoteActiveId ? `panel-${remoteActiveId}` : undefined}
                  role={remoteActiveId ? "tabpanel" : undefined}
                  aria-labelledby={
                    remoteActiveId ? `tab-${remoteActiveId}` : undefined
                  }
                >
                  {remoteNotices}
                  {remoteSide?.type === "thread" && remotePanels.chatBackend ? (
                    <ChatBackendProvider value={remotePanels.chatBackend}>
                      <div className="terminal-layout">
                        <Suspense
                          fallback={
                            <div role="status">{t("Loading chat…")}</div>
                          }
                        >
                          <builtinViews.thread
                            key={remoteSide.id}
                            tab={remoteSide}
                            projectPath={remoteRoot}
                            workspaceId={remoteSelectedRow.workspaceId}
                            onFocus={() => {}}
                            onClose={() => remotePanels.close(remoteSide.id)}
                            onChange={(change) =>
                              remotePanels.changeThread(remoteSide.id, change)
                            }
                          />
                        </Suspense>
                      </div>
                    </ChatBackendProvider>
                  ) : remoteSide?.type === "diff" && remoteBackend ? (
                    <BackendProvider value={remoteBackend}>
                      <builtinViews.diff
                        key={`${remoteSide.root}:${remoteSide.relative}:${remoteSide.staged}`}
                        tab={remoteSide}
                        requestRevision={0}
                        onOpenFile={() =>
                          openRemoteFile(
                            remoteRelative(
                              remoteSide.root,
                              remoteSide.relative,
                            ),
                          )
                        }
                      />
                    </BackendProvider>
                  ) : remoteSide?.type === "commit" && remoteBackend ? (
                    <BackendProvider value={remoteBackend}>
                      <builtinViews.commit
                        key={`${remoteSide.root}:${remoteSide.commit}`}
                        root={remoteSide.root}
                        commitId={remoteSide.commit}
                        onOpenFile={(path) =>
                          openRemoteFile(remoteRelative(remoteSide.root, path))
                        }
                        onOpenCommit={(commit) =>
                          remotePanels.openCommit(
                            remoteSide.root,
                            commit.id,
                            `${commit.shortId} · ${commit.subject}`,
                          )
                        }
                        onError={setError}
                      />
                    </BackendProvider>
                  ) : remoteSide?.type === "file" && remotePanels.preview ? (
                    <TunnelFilePreview preview={remotePanels.preview} />
                  ) : remoteTab?.type === "terminal" ? (
                    <div className="terminal-layout" ref={terminalLayout}>
                      <SplitView
                        key={remoteTab.id}
                        layout={remoteTab.layout}
                        profile={{
                          ...REMOTE_PROFILE,
                          name: remoteSelectedRow.hostName,
                        }}
                        profiles={[]}
                        activePaneId={remoteTab.activePaneId}
                        overview={terminalOverview}
                        revealTitles={revealTerminalTitles}
                        onFocus={remote.actions.focusPane}
                        onRestart={(id) =>
                          remoteManage && remote.actions.restart(id)
                        }
                        onResize={remote.actions.resize}
                        onMove={remoteManage ? remote.actions.move : () => {}}
                        onClosePane={(id) => closeRemotePanes([id])}
                        onKeepActivePane={() =>
                          closeRemotePanes(
                            layoutPanes(remoteTab.layout)
                              .map((pane) => pane.id)
                              .filter((id) => id !== remoteTab.activePaneId),
                          )
                        }
                        onPluginState={() => {}}
                        onFilePosition={() => {}}
                        onPreviewView={() => {}}
                        onPreviewResize={() => {}}
                        onOpenFile={() => {}}
                        onThreadChange={() => {}}
                        projectPath=""
                        workspaceId={remoteTab.id}
                      />
                    </div>
                  ) : (
                    <div className="empty-message" role="status">
                      {remoteSelectedRow.pinMismatch ? null : remote.error ? (
                        <>
                          <h2>{t("The workspace could not be opened")}</h2>
                          <p>
                            {remote.error === "DEVICE_STORE_UNREADABLE"
                              ? macOS
                                ? t(
                                    "Lomi could not read this device's secure storage. Unlock the login keychain, then try again.",
                                  )
                                : windows
                                  ? t(
                                      "Lomi could not read this device's secure storage.",
                                    )
                                  : t(
                                      "Lomi could not read this device's secure storage. On Linux, start a Secret Service provider such as GNOME Keyring or KWallet, then try again.",
                                    )
                              : t("Connection failed ({code}).", {
                                  code: remote.error,
                                })}
                          </p>
                          <button
                            className="button"
                            onClick={remote.actions.retry}
                          >
                            {t("Try again")}
                          </button>
                        </>
                      ) : remoteWorkspace ? (
                        <>
                          <p>{t("This workspace has no terminals yet.")}</p>
                          <button
                            className="button button-primary"
                            disabled={remote.busy || !remoteManage}
                            onClick={remote.actions.create}
                          >
                            {t("New terminal")}
                          </button>
                        </>
                      ) : (
                        t("Connecting to the Host…")
                      )}
                    </div>
                  )}
                </main>
              ) : (
                <Welcome
                  busy={browsing}
                  onSource={(kind) =>
                    kind === "local" ? void browse() : setProjectSource(kind)
                  }
                  onNewFile={() => void browse("file")}
                />
              )}
            </div>
            <footer
              className="statusbar"
              data-settings-hidden={settings.active || undefined}
            >
              {workspaceToggle}
              {remoteSelectedRow && (
                <MicStatusButton
                  target={dictationTarget}
                  side={session.sidebarSides.git}
                />
              )}
              {remoteSidebars.map((panel) => (
                <div
                  key={panel}
                  className="status-panel-control"
                  data-side={session.sidebarSides[panel]}
                >
                  <SidebarToggle
                    panel={panel}
                    className={
                      panel === "git" ? "branch-status" : "icon-button"
                    }
                    side={session.sidebarSides[panel]}
                    active={sidebarOpen(panel)}
                    title={
                      panel === "files"
                        ? shortcutTitle(
                            t("Toggle file explorer"),
                            bindings.toggleExplorer,
                          )
                        : shortcutTitle(
                            t("Toggle source control"),
                            bindings.toggleSourceControl,
                          )
                    }
                    onToggle={() =>
                      change((state) => toggleSidebar(state, panel))
                    }
                    onMove={(side) =>
                      change((state) => moveSidebar(state, panel, side))
                    }
                  >
                    {panel === "git" ? (
                      <>
                        <GitBranch size={12} />
                        {remoteGit.repositories.length === 1 &&
                        remoteGit.repositories[0].branch
                          ? remoteGit.repositories[0].branch
                          : remoteGit.repositories.length > 1
                            ? tp(
                                remoteGit.repositories.length,
                                "{count} repository",
                                "{count} repositories",
                              )
                            : t("Source Control")}
                        {remoteGitChanges > 0 && (
                          <span className="count-badge">
                            {remoteGitChanges}
                          </span>
                        )}
                      </>
                    ) : undefined}
                  </SidebarToggle>
                </div>
              ))}
              {remoteTab?.type === "terminal" && !remoteSide && (
                <div
                  className="status-panel-control"
                  data-side={session.terminalOverviewSide}
                >
                  <SidebarToggle
                    panel="terminalOverview"
                    side={session.terminalOverviewSide}
                    title={shortcutTitle(
                      t("Toggle terminal overview"),
                      bindings.terminalOverview,
                    )}
                    active={terminalOverview}
                    onToggle={() => setTerminalOverview((shown) => !shown)}
                    onMove={(side) =>
                      change((state) => ({
                        ...state,
                        terminalOverviewSide: side,
                      }))
                    }
                  />
                </div>
              )}
              <Slot name="statusbar" />
              {cliIntegrations.bar}
              <span className="status-spacer" />
            </footer>
            {dialog && (
              <AppDialog dialog={dialog} onClose={() => setDialog(null)} />
            )}
            {projectSourceDialog}
            {commandPicker && (
              <CommandPicker
                settingsActive={settings.active}
                onClose={() => setCommandPicker(false)}
                onBuiltin={(id) => {
                  setCommandPicker(false);
                  executeBuiltin.current(id);
                }}
                onError={setError}
              />
            )}
            {updater.dialog}
            {closeGuard.dialog}
            {gitApproval.dialog}

            {agentNotifications.dialog}
          </div>
        </SlotProvider>
      </HostContext.Provider>
    );
  }
  const { project, workspace, tab } = selected;
  const panel = activePanel(tab);
  const editorDocument =
    panel?.type === "file" ? loadedEditor(panel) : undefined;
  const profile =
    tab.type === "terminal"
      ? info.profiles.find((profile) => profile.id === tab.profileId)
      : undefined;
  const allPanes = tab.type === "terminal" ? layoutPanes(tab.layout) : [];
  // Git replaces files on disk here, so editors neither save nor reload meanwhile.
  const changeWorktree = async (operation: () => Promise<void>) => {
    if (fileOperationBusy.current)
      throw new Error(t("Wait for the current file operation to finish."));
    fileOperationBusy.current = true;
    let resume: (() => void) | undefined;
    try {
      resume = await pauseEditorFileOperations();
      await operation();
    } finally {
      resume?.();
      fileOperationBusy.current = false;
      setDiffRevision((value) => value + 1);
    }
  };
  const totalGitChanges = git.repositories.reduce(
    (sum, repository) => sum + repository.changes.length,
    0,
  );
  const sidebarPanels: SidebarPanel[] = ["files", "git"];
  const pluginSidebarViews = workspace.pluginSidebars ?? [];
  const pluginSidebars = pluginSidebarViews
    .filter((panel) => sidebarOpen(panel.viewType as SidebarPanel))
    .map((panel) => {
      const side =
        session.sidebarSides[panel.viewType as SidebarPanel] ?? "left";
      const width = side === "left" ? "sidebarWidth" : "rightSidebarWidth";
      return (
        <Sidebar
          key={panel.id}
          side={side}
          width={session[width]}
          label={panel.title}
          onResize={(value) =>
            change((state) => ({ ...state, [width]: value }))
          }
        >
          <Slot name="sidebar-actions" />
          <PluginPanel
            panel={panel}
            placement="sidebar"
            active
            onFocus={() => {
              setFocusedPlugin(panel.id);
              pluginHost.setContext({
                ...hostContext,
                activePanelId: panel.id,
                viewType: panel.viewType,
              });
            }}
            setState={(value) =>
              change((state) => updatePluginPanel(state, panel.id, value))
            }
            onClose={() =>
              void (async () => {
                if (await closeGuard.confirm(new Set([panel.id]), []))
                  change((state) =>
                    updateWorkspace(state, workspace.id, (w) => ({
                      ...w,
                      pluginSidebars: w.pluginSidebars?.filter(
                        (p) => p.id !== panel.id,
                      ),
                    })),
                  );
              })()
            }
          />
        </Sidebar>
      );
    });
  const pluginSidebarToggles = pluginSidebarViews.map((panel) => (
    <div
      className="status-panel-control"
      data-side={session.sidebarSides[panel.viewType as SidebarPanel] ?? "left"}
      key={panel.id}
    >
      <SidebarToggle
        panel={panel.viewType as SidebarPanel}
        side={session.sidebarSides[panel.viewType as SidebarPanel] ?? "left"}
        active={sidebarOpen(panel.viewType as SidebarPanel)}
        title={panel.title}
        onToggle={() =>
          change((state) =>
            toggleSidebar(state, panel.viewType as SidebarPanel),
          )
        }
        onMove={(side) =>
          change((state) =>
            moveSidebar(state, panel.viewType as SidebarPanel, side),
          )
        }
      />
    </div>
  ));
  const selectTab = (id: string) =>
    change((state) =>
      updateWorkspace(state, workspace.id, (workspace) => ({
        ...workspace,
        activeTabId: id,
      })),
    );
  const modifyTab = (
    transform: (tab: TerminalTab) => TerminalTab,
    animate = false,
  ) =>
    change(
      (state) =>
        updateTab(state, tab.id, (current) =>
          current.type === "terminal" ? transform(current) : current,
        ),
      animate,
    );
  const split = (axis: Split["axis"]) => {
    const state = currentSession.current;
    const selection = state ? active(state) : undefined;
    const container = terminalLayout.current;
    if (!container || selection?.tab.type !== "terminal") return;
    const current = selection.tab;
    const pane = layoutPanes(current.layout).find(
      (pane) => pane.id === current.activePaneId,
    );
    if (!pane) return;
    if (
      !canSplitPane(current.layout, pane.id, axis, {
        width: container.clientWidth,
        height: container.clientHeight,
      })
    ) {
      setPaneNotice(
        t(
          "No room for another terminal in this direction. Enlarge the window, hide the sidebar, or resize the panels.",
        ),
      );
      return;
    }
    const added = newPane(
      pane.type === "terminal"
        ? (runningTerminal(pane.id)?.getSnapshot().cwd ?? pane.cwd)
        : selection.project.path,
    );
    if (pane.type === "terminal" && pane.profileId !== undefined)
      added.profileId = pane.profileId;
    if (sharedHostBackend)
      stageSharedHostCreate(added.id, {
        kind: "split",
        targetPaneId: pane.id,
        axis,
      });
    setPaneNotice("");
    change(
      (state) =>
        updateTab(state, current.id, (tab) => ({
          ...tab,
          layout: splitPane(current.layout, pane.id, axis, added),
          activePaneId: added.id,
        })),
      true,
    );
  };
  const closePane = async (id: string) => {
    const state = currentSession.current;
    if (!state) return;
    const current = active(state)?.tab;
    if (current?.type !== "terminal") return;
    const pane = layoutPanes(current.layout).find((pane) => pane.id === id);
    if (!pane) return;
    if (current.layout.type !== "split") {
      await closeTab(current.id);
      return;
    }
    const closeIds = new Set([id]);
    if (
      !(await closeGuard.confirm(
        closeIds,
        pane.type === "terminal" ? [id] : [],
      ))
    )
      return;

    if (!(await prepareAndroidRemoval(closeIds))) return;
    if (pane.type === "terminal") closeWorkspaceTerminals([id], workspace.id);
    if (pane.type === "thread") deleteDraft(id);
    change(
      (state) =>
        updateTab(state, current.id, (tab) => {
          if (tab.type !== "terminal") return tab;
          const layout = removePane(tab.layout, id);
          if (!layout) return tab;
          return {
            ...tab,
            layout,
            activePaneId:
              tab.activePaneId === id
                ? layoutPanes(layout)[0].id
                : tab.activePaneId,
          };
        }),
      true,
    );
  };
  const restartPane = async (
    id: string,
    useProjectDirectory = false,
    selectedProfileId?: string,
  ) => {
    const pane =
      tab.type === "terminal"
        ? layoutPanes(tab.layout).find((candidate) => candidate.id === id)
        : undefined;
    if (
      pane?.type === "terminal" &&
      pane.profileId === "" &&
      !selectedProfileId
    ) {
      setDialog({
        type: "environment",
        title: t("Restart terminal"),
        profiles: info.profiles,
        selected: "",
        submit: (profileId) =>
          void restartPane(id, useProjectDirectory, profileId),
      });
      return;
    }
    const closeIds = new Set([id]);
    if (!(await closeGuard.confirm(closeIds, [id]))) return;

    closeWorkspaceTerminals([id], workspace.id);
    modifyTab((tab) => {
      let activePaneId = tab.activePaneId;
      const layout = mapLayout(tab.layout, (pane) => {
        if (pane.id !== id) return pane;
        const added = newPane(
          useProjectDirectory || pane.profileId === ""
            ? project.path
            : pane.cwd,
        );
        if (pane.type === "terminal" && pane.profileId !== undefined)
          added.profileId = pane.profileId;
        if (selectedProfileId) added.profileId = selectedProfileId;
        if (sharedHostBackend)
          stageSharedHostCreate(added.id, { kind: "create" });
        if (activePaneId === id) activePaneId = added.id;
        return added;
      });
      return { ...tab, layout, activePaneId };
    });
  };
  const changeEnvironment = () => {
    if (tab.type !== "terminal") return;
    setDialog({
      type: "environment",
      title: t("Change terminal environment"),
      profiles: info.profiles,
      selected: tab.profileId,
      submit: async (profileId) => {
        const ids = panes(tab.layout).map((pane) => pane.id);
        const closeIds = new Set(ids);
        if (!(await closeGuard.confirm(closeIds, ids))) return;

        closeWorkspaceTerminals(ids, workspace.id);
        const layout = mapLayout(tab.layout, () => newPane(project.path));
        modifyTab((tab) => ({
          ...tab,
          profileId,
          layout,
          activePaneId: panel?.type === "file" ? panel.id : panes(layout)[0].id,
        }));
      },
    });
  };
  const openFile = async (
    relative: string,
    root = project.path,
    match?: SearchMatch,
  ) => {
    const request = ++fileOpenRequest.current;
    try {
      const normalized = await api<string>("resolve_editor_file", {
        root,
        relative,
      });
      change((state) => {
        const previous = state.projects
          .flatMap((project) => project.workspaces)
          .find((candidate) => candidate.id === workspace.id)?.activeTabId;
        const opened = openFileTab(state, workspace.id, root, normalized);
        const file = match
          ? opened.projects
              .flatMap((project) => project.workspaces)
              .find((candidate) => candidate.id === workspace.id)
              ?.tabs.flatMap(filesInTab)
              .find(
                (file) => file.root === root && file.relative === normalized,
              )
          : undefined;
        const next = file
          ? updateFilePreviewView(opened, file.id, "editor")
          : opened;
        return request === fileOpenRequest.current || !previous
          ? next
          : updateWorkspace(next, workspace.id, (workspace) => ({
              ...workspace,
              activeTabId: previous,
            }));
      });
      if (match && request === fileOpenRequest.current) {
        const file = currentSession.current?.projects
          .flatMap((project) => project.workspaces)
          .find((candidate) => candidate.id === workspace.id)
          ?.tabs.flatMap(filesInTab)
          .find((file) => file.root === root && file.relative === normalized);
        if (file) {
          const document = await openEditorDocument(file);
          if (
            request === fileOpenRequest.current &&
            active(currentSession.current!)?.workspace.id === workspace.id
          )
            document.selectMatch(match);
        }
      }
    } catch (error) {
      setError(errorMessage(error));
    }
  };
  // Language servers show other files (go to definition) through this.
  setEditorFileOpener(openFile);
  const applyDiskFileChange = (
    result: FileChange | FileChange[],
    canonicalChange?: FileChange,
  ) => {
    change((state) => {
      const next = applyFileChange(state, result, defaultProfileId);
      relocateEditorFiles(state, next, canonicalChange);
      const kept = new Set(next.projects.map((project) => project.id));
      const removedTerminalWorkspaces = Object.fromEntries(
        state.projects
          .filter((project) => !kept.has(project.id))
          .flatMap((project) =>
            project.workspaces.flatMap((workspace) =>
              workspace.tabs.flatMap((tab) =>
                tab.type === "terminal"
                  ? panes(tab.layout).map((pane) => [pane.id, workspace.id])
                  : [],
              ),
            ),
          ),
      );
      closeWorkspaceTerminals(
        Object.keys(removedTerminalWorkspaces),
        removedTerminalWorkspaces,
      );
      return next;
    });
    git.refresh();
  };
  const operateFile = async (
    relative: string,
    operation: FileOperation,
  ): Promise<boolean> => {
    if (fileOperationBusy.current)
      throw new Error(t("Another file operation is in progress."));
    fileOperationBusy.current = true;
    let resume: (() => void) | undefined;
    try {
      const current = currentSession.current!;
      const requiredRoots = new Set([project.path]);
      if (operation.kind === "copy" || operation.kind === "move")
        requiredRoots.add(operation.sourceRoot);
      const roots = new Set([
        ...requiredRoots,
        ...current.projects.map((project) => project.path),
        ...fileTabs(current)
          .filter((file) => !file.untitled)
          .map((file) => file.root),
      ]);
      const aliases = (
        await Promise.all(
          [...roots].map(async (root) => {
            try {
              return {
                root,
                canonical: await api<string>("resolve_project_entry", {
                  root,
                  relative: "",
                }),
              };
            } catch (error) {
              if (requiredRoots.has(root)) throw error;
              return null;
            }
          }),
        )
      ).filter(
        (alias): alias is { root: string; canonical: string } => alias !== null,
      );
      const deleting =
        operation.kind === "trash" || operation.kind === "delete";
      const expectedPath = deleting
        ? await api<string>("resolve_project_entry", {
            root: project.path,
            relative,
          })
        : undefined;
      if (expectedPath) {
        const targets = fileChangeAliases(
          { oldPath: expectedPath, newPath: null },
          aliases,
          project.path,
        ).flatMap((change) => (change.oldPath ? [change.oldPath] : []));
        const affectsProject = (project: Project) =>
          targets.some((path) => containsPath(path, project.path));
        const ids = new Set(
          fileTabs(currentSession.current!)
            .filter(
              (file) =>
                targets.some(
                  (path) =>
                    containsPath(path, absoluteFilePath(file)) ||
                    containsPath(
                      path,
                      loadedEditor(file)?.path ?? absoluteFilePath(file),
                    ),
                ) ||
                currentSession.current!.projects.some(
                  (project) =>
                    affectsProject(project) &&
                    project.workspaces.some((workspace) =>
                      workspace.tabs
                        .flatMap(filesInTab)
                        .some((view) => view.id === file.id),
                    ),
                ),
            )
            .map((file) => file.id),
        );
        if (
          !(await closeGuard.confirm(
            ids,
            currentSession
              .current!.projects.filter(affectsProject)
              .flatMap((project) =>
                project.workspaces.flatMap((workspace) =>
                  workspace.tabs.flatMap((tab) =>
                    tab.type === "terminal"
                      ? panes(tab.layout).map((pane) => pane.id)
                      : [],
                  ),
                ),
              ),
          ))
        )
          return false;
      }
      resume = await pauseEditorFileOperations();
      const result = await api<FileChange>("file_operation", {
        root: project.path,
        relative,
        operation,
        expectedPath,
      });
      applyDiskFileChange(
        fileChangeAliases(result, aliases, project.path),
        result,
      );
      if (result.warning) setError(result.warning);
      return true;
    } finally {
      resume?.();
      fileOperationBusy.current = false;
    }
  };
  const openHistoryCommit = (
    commit: import("./api").GitCommitSummary,
    root: string,
  ) => {
    if (!root) return;
    change((state) =>
      openCommitTab(
        state,
        workspace.id,
        root,
        commit.id,
        `${commit.shortId} · ${commit.subject}`,
      ),
    );
  };
  const diff = (path: string, staged: boolean, root: string) => {
    setDiffRevision((value) => value + 1);
    change((state) => openDiffTab(state, workspace.id, root, path, staged));
  };

  return (
    <HostContext.Provider value={hostContext}>
      <SlotProvider>
        <PluginFills />
        <div className="app-shell">
          <header
            className="titlebar"
            style={titlebarStyle}
            data-tauri-drag-region
          >
            {projectPicker}
            <TabBar
              key={workspace.id}
              stripRef={tabStrip}
              tabs={workspace.tabs}
              usage={workspaceUsage}
              modified={
                new Set(
                  workspace.tabs
                    .filter(
                      (tab) =>
                        filesInTab(tab).some(
                          (file) => loadedEditor(file)?.dirty,
                        ) ||
                        (tab.type === "terminal"
                          ? layoutPanes(tab.layout).some((p) =>
                              pluginHost.isDirty(p.id),
                            )
                          : pluginHost.isDirty(tab.id)),
                    )
                    .map((tab) => tab.id),
                )
              }
              activeTabId={tab.id}
              settings={{
                opened: false,
                active: false,
                onSelect: settings.select,
                onClose: closeSettings,
              }}
              newTabTitle={shortcutTitle(t("New tab"), bindings.newTab)}
              onNew={() => addTab()}
              onNewChat={addChat}
              onNewAndroid={() =>
                change((state) => {
                  const added = newAndroidTab();
                  return updateWorkspace(state, workspace.id, (current) => ({
                    ...current,
                    tabs: [...current.tabs, added],
                    activeTabId: added.id,
                  }));
                })
              }
              onNewBrowser={() =>
                change((state) => {
                  const added = newBrowserTab();
                  return updateWorkspace(state, workspace.id, (current) => ({
                    ...current,
                    tabs: [...current.tabs, added],
                    activeTabId: added.id,
                  }));
                })
              }
              onNewFile={() =>
                change((state) => {
                  const file = newFileTab(state);
                  return updateWorkspace(state, workspace.id, (current) => ({
                    ...current,
                    tabs: [...current.tabs, file],
                    activeTabId: file.id,
                  }));
                })
              }
              onSelect={(id) => {
                settings.leave();
                selectTab(id);
              }}
              onClose={closeTab}
              mergeContainer={terminalLayout}
              canMove={(id) => {
                const movedTab = workspace.tabs.find(
                  (candidate) => candidate.id === id,
                );
                const containsSharedTerminal =
                  sharedHostBackend &&
                  movedTab?.type === "terminal" &&
                  layoutPanes(movedTab.layout).some(
                    (pane) =>
                      pane.type === "terminal" && !isAgentTerminal(pane.id),
                  );
                return containsSharedTerminal
                  ? t("Shared terminal tab order cannot currently be changed.")
                  : true;
              }}
              canMerge={(id, targetId, side) => {
                const sourceTab = workspace.tabs.find(
                  (candidate) => candidate.id === id,
                );
                const targetTab = workspace.tabs.find(
                  (candidate) => candidate.id === targetId,
                );
                const hostPanes =
                  sharedHostBackend && sourceTab?.type === "terminal"
                    ? layoutPanes(sourceTab.layout).filter(
                        (pane) =>
                          pane.type === "terminal" && !isAgentTerminal(pane.id),
                      )
                    : [];
                if (!hostPanes.length) return true;
                const ownership = sharedHostPaneOwnership(
                  workspace.id,
                  hostPanes[0].id,
                );
                if (ownership.kind === "pending") return ownership.reason;
                const view = sharedHostView.current;
                const targetAlias =
                  targetTab?.type === "terminal"
                    ? view?.aliases.find(
                        (alias) => alias.desktopTabId === targetTab.id,
                      )
                    : undefined;
                const targetHostTab = targetAlias
                  ? view?.state.tabs.find(
                      (candidate) => candidate.tabId === targetAlias.hostTabId,
                    )
                  : undefined;
                if (
                  sourceTab?.type !== "terminal" ||
                  hostPanes.length !== 1 ||
                  layoutPanes(sourceTab.layout).length !== 1 ||
                  side === "top" ||
                  side === "bottom" ||
                  !targetAlias ||
                  targetHostTab?.layout.kind !== "pane" ||
                  targetHostTab.layout.pane.paneId !== targetAlias.hostPaneId
                )
                  return t(
                    "Shared tabs can merge only as one horizontal split between single-pane shared tabs.",
                  );
                const element = terminalLayout.current;
                if (!element)
                  return t("The shared terminal layout is still loading.");
                const proposed = mergeTabs(workspace, id, targetId, side, {
                  width: element.clientWidth,
                  height: element.clientHeight,
                });
                return proposed === workspace
                  ? t(
                      "This shared terminal move does not fit a horizontal split.",
                    )
                  : true;
              }}
              onMove={(id, beforeId) => {
                const movedTab = workspace.tabs.find(
                  (candidate) => candidate.id === id,
                );
                const containsSharedTerminal =
                  sharedHostBackend &&
                  movedTab?.type === "terminal" &&
                  layoutPanes(movedTab.layout).some(
                    (pane) =>
                      pane.type === "terminal" && !isAgentTerminal(pane.id),
                  );
                if (containsSharedTerminal) {
                  setError(
                    t("Shared terminal tab order cannot currently be changed."),
                  );
                  return;
                }
                change((state) =>
                  updateWorkspace(state, workspace.id, (current) =>
                    moveTab(current, id, beforeId),
                  ),
                );
              }}
              onMerge={(id, targetId, side) => {
                if (settings.activeRef.current) return;
                const container = terminalLayout.current;
                if (!container) return;
                const sourceTab = workspace.tabs.find(
                  (candidate) => candidate.id === id,
                );
                const targetTab = workspace.tabs.find(
                  (candidate) => candidate.id === targetId,
                );
                const sourceHostPanes =
                  sharedHostBackend && sourceTab?.type === "terminal"
                    ? layoutPanes(sourceTab.layout).filter(
                        (pane) =>
                          pane.type === "terminal" && !isAgentTerminal(pane.id),
                      )
                    : [];
                if (sourceHostPanes.length) {
                  const view = sharedHostView.current;
                  const targetAlias =
                    targetTab?.type === "terminal"
                      ? view?.aliases.find(
                          (alias) => alias.desktopTabId === targetTab.id,
                        )
                      : undefined;
                  const targetHostTab = targetAlias
                    ? view?.state.tabs.find(
                        (candidate) =>
                          candidate.tabId === targetAlias.hostTabId,
                      )
                    : undefined;
                  if (
                    sourceTab?.type !== "terminal" ||
                    sourceHostPanes.length !== 1 ||
                    layoutPanes(sourceTab.layout).length !== 1 ||
                    side === "top" ||
                    side === "bottom" ||
                    !targetAlias ||
                    targetHostTab?.layout.kind !== "pane" ||
                    targetHostTab.layout.pane.paneId !== targetAlias.hostPaneId
                  ) {
                    setError(
                      t(
                        "Shared tabs can merge only as one horizontal split between single-pane shared tabs.",
                      ),
                    );
                    return;
                  }
                  void moveSharedHostPane(
                    workspace.id,
                    project.path,
                    sourceHostPanes[0].id,
                    targetAlias.desktopPaneId,
                    side,
                  ).catch((error) => setError(errorMessage(error)));
                  return;
                }
                change(
                  (state) =>
                    updateWorkspace(state, workspace.id, (current) =>
                      current.activeTabId === targetId
                        ? mergeTabs(
                            current,
                            id,
                            targetId,
                            side,
                            {
                              width: container.clientWidth,
                              height: container.clientHeight,
                            },
                            defaultProfileId,
                          )
                        : current,
                    ),
                  true,
                );
              }}
              onRename={(candidate) =>
                setDialog({
                  type: "name",
                  title: t("Rename tab"),
                  initial: tabTitle(candidate),
                  submit: (title) => {
                    const shared =
                      sharedHostBackend &&
                      candidate.type === "terminal" &&
                      layoutPanes(candidate.layout).some(
                        (pane) =>
                          pane.type === "terminal" && !isAgentTerminal(pane.id),
                      );
                    if (shared) {
                      void renameSharedHostTab(
                        workspace.id,
                        project.path,
                        candidate.id,
                        title,
                      ).catch((error) => setError(errorMessage(error)));
                      return;
                    }
                    change((state) =>
                      updateTab(state, candidate.id, (tab) => ({
                        ...tab,
                        customTitle: title,
                      })),
                    );
                  },
                })
              }
            />
            <div className="titlebar-space" data-tauri-drag-region />
            {agentUsage.bar}
            <TitlebarAccount
              key="account"
              onError={setError}
              onOpenSettings={openSettings}
            />
            <WindowControls onError={setError} />
          </header>
          {notice}
          {settingsPanel}
          <div
            className="work-area"
            ref={workArea}
            data-settings-hidden={settings.active || undefined}
            inert={settings.active}
            aria-hidden={settings.active || undefined}
          >
            <ToastViewport />
            {workspacePanel}
            {pluginSidebars}
            {sidebarPanels.filter(sidebarOpen).map((panel) => {
              const side = session.sidebarSides[panel];
              const widthKey =
                side === "left" ? "sidebarWidth" : "rightSidebarWidth";
              return (
                <Sidebar
                  key={panel}
                  side={side}
                  width={session[widthKey]}
                  label={
                    panel === "files" ? t("Explorer") : t("Source Control")
                  }
                  onResize={(width) =>
                    change((state) => ({ ...state, [widthKey]: width }))
                  }
                >
                  {panel === "files" ? (
                    sharedHostBackend ? (
                      <HostWorkspacePanels
                        key={`host-files-${workspace.id}`}
                        panel="files"
                        workspaceId={workspace.id}
                        workspaceName={workspace.name}
                        rootPath={project.path}
                      />
                    ) : (
                      <Explorer
                        key={project.path}
                        root={project.path}
                        explorerOpenOnSingleClick={
                          preferences.explorerOpenOnSingleClick
                        }
                        onTerminal={addTab}
                        onOpenFile={(relative, match) =>
                          void openFile(relative, project.path, match)
                        }
                        repositories={git.repositories}
                        onRefreshGit={git.refresh}
                        onOpenCommit={openHistoryCommit}
                        onOperation={operateFile}
                        onError={setError}
                      />
                    )
                  ) : sharedHostBackend ? (
                    <HostWorkspacePanels
                      key={`host-git-${workspace.id}`}
                      panel="git"
                      workspaceId={workspace.id}
                      workspaceName={workspace.name}
                      rootPath={project.path}
                    />
                  ) : (
                    <SourceControl
                      key={project.path}
                      projectRoot={project.path}
                      repositories={git.repositories}
                      state={sourceControlState}
                      errors={git.errors}
                      limited={git.limited}
                      loading={git.loading}
                      onRefresh={git.refresh}
                      onPull={(root, rebase) =>
                        changeWorktree(() => api("git_pull", { root, rebase }))
                      }
                      onAction={(root, action) =>
                        changeWorktree(() =>
                          api("git_action", { root, action }),
                        )
                      }
                      onDiff={(root, path, staged) => diff(path, staged, root)}
                      onOpenCommit={(root, commit) =>
                        openHistoryCommit(commit, root)
                      }
                      onOpenFile={(root, path) => void openFile(path, root)}
                      onDiscard={async (root, change) => {
                        if (fileOperationBusy.current)
                          throw new Error(
                            t("Wait for the current file operation to finish."),
                          );
                        fileOperationBusy.current = true;
                        let resume: (() => void) | undefined;
                        try {
                          resume = await pauseEditorFileOperations();
                          const path = `${root.replace(/[\\/]$/, "")}/${change.path}`;
                          if (
                            fileTabs(currentSession.current!).some((file) => {
                              const document = loadedEditor(file);
                              return (
                                document?.dirty &&
                                containsPath(path, document.path)
                              );
                            })
                          )
                            throw new Error(
                              t(
                                "Save or discard unsaved editor changes before discarding Git changes.",
                              ),
                            );
                          const result = await api<FileChange>("git_discard", {
                            root,
                            change,
                          });
                          if (result.warning) setError(result.warning);
                        } finally {
                          resume?.();
                          fileOperationBusy.current = false;
                        }
                      }}
                      onError={setError}
                    />
                  )}
                </Sidebar>
              );
            })}
            <main
              className="terminal-stage"
              ref={terminalStage}
              data-desktop-panel-id={
                tab.type === "terminal" ? undefined : tab.id
              }
              id={`panel-${tab.id}`}
              role="tabpanel"
              aria-labelledby={`tab-${tab.id}`}
            >
              {tab.type === "diff" ? (
                <builtinViews.diff
                  key={tab.id}
                  tab={tab}
                  requestRevision={diffRevision}
                  onOpenFile={() => void openFile(tab.relative, tab.root)}
                />
              ) : tab.type === "commit" ? (
                <builtinViews.commit
                  key={tab.id}
                  root={tab.root}
                  commitId={tab.commit}
                  agentPanelId={tab.id}
                  agentRestricted={tab.agentGit === true}
                  onOpenFile={(path) => void openFile(path, tab.root)}
                  onOpenCommit={(commit) => openHistoryCommit(commit, tab.root)}
                  onError={setError}
                />
              ) : tab.type !== "terminal" ? (
                // The merge target for tab drops: any panel splits like terminals.
                <div className="terminal-layout" ref={terminalLayout}>
                  {tab.type === "android" ? (
                    <Suspense
                      fallback={
                        <div role="status">{t("Loading Android…")}</div>
                      }
                    >
                      <builtinViews.android
                        key={tab.id}
                        tab={tab}
                        onClose={() => void closeTab(tab.id)}
                      />
                    </Suspense>
                  ) : tab.type === "thread" ? (
                    <Suspense
                      fallback={<div role="status">{t("Loading chat…")}</div>}
                    >
                      <builtinViews.thread
                        key={tab.id}
                        tab={tab}
                        projectPath={project.path}
                        workspaceId={workspace.id}
                        onFocus={() => {}}
                        onClose={() => void closeTab(tab.id)}
                        onChange={(change) => changeThread(tab.id, change)}
                      />
                    </Suspense>
                  ) : tab.type === "browser" ? (
                    <builtinViews.browser
                      key={tab.id}
                      tab={tab}
                      onClose={() => void closeTab(tab.id)}
                    />
                  ) : tab.type === "plugin" ? (
                    <PluginPanel
                      panel={tab}
                      active
                      setState={(value) =>
                        change((state) =>
                          updatePluginPanel(state, tab.id, value),
                        )
                      }
                      onFocus={() => {}}
                      onClose={() => void closeTab(tab.id)}
                    />
                  ) : (
                    <Suspense
                      fallback={
                        <div className="empty-message" role="status">
                          {t("Loading editor…")}
                        </div>
                      }
                    >
                      <builtinViews.file
                        key={tab.id}
                        tab={tab}
                        onOpenFile={(root, relative) =>
                          void openFile(relative, root)
                        }
                        onPreviewView={(view) =>
                          change((state) =>
                            updateFilePreviewView(state, tab.id, view),
                          )
                        }
                        onPreviewResize={(ratio) =>
                          change((state) =>
                            updateFilePreviewRatio(state, tab.id, ratio),
                          )
                        }
                        onPosition={(position) =>
                          change((state) =>
                            updateFilePosition(state, tab.id, position),
                          )
                        }
                      />
                    </Suspense>
                  )}
                </div>
              ) : (
                <div className="terminal-layout" ref={terminalLayout}>
                  <SplitView
                    key={tab.id}
                    layout={tab.layout}
                    profile={profile}
                    sharedHost={
                      sharedHostBackend
                        ? {
                            workspaceId: workspace.id,
                            workspaceName: workspace.name,
                            rootPath: project.path,
                            desktopTabId: tab.id,
                            tabName: tabTitle(tab),
                          }
                        : undefined
                    }
                    profiles={info.profiles}
                    activePaneId={tab.activePaneId}
                    overview={terminalOverview}
                    revealTitles={revealTerminalTitles}
                    onFocus={(id) => {
                      if (id !== tab.activePaneId)
                        modifyTab((tab) => ({ ...tab, activePaneId: id }));
                    }}
                    onRestart={restartPane}
                    tabDrop={{
                      strip: tabStrip,
                      tabs: workspace.tabs,
                      sourceTabId: tab.id,
                      canDrop: (id, destination) => {
                        const selected = currentSession.current
                          ? active(currentSession.current)
                          : undefined;
                        const container = terminalLayout.current;
                        if (
                          settings.activeRef.current ||
                          !container ||
                          selected?.workspace.id !== workspace.id ||
                          selected.tab.id !== tab.id
                        )
                          return false;
                        const source = sharedHostPaneOwnership(
                          workspace.id,
                          id,
                        );
                        if (source.kind === "pending") return source.reason;
                        const moved = movePaneToTab(
                          selected.workspace,
                          tab.id,
                          id,
                          destination,
                          {
                            width: container.clientWidth,
                            height: container.clientHeight,
                          },
                        );
                        if (moved === selected.workspace) return false;
                        if (source.kind !== "host") return true;
                        if (destination.type !== "tab")
                          return t(
                            "Shared terminals cannot move to a new tab yet.",
                          );
                        const destinationTab = selected.workspace.tabs.find(
                          (candidate) => candidate.id === destination.tabId,
                        );
                        const view = sharedHostView.current;
                        const targetAlias = view?.aliases.find(
                          (alias) => alias.desktopTabId === destination.tabId,
                        );
                        const targetHostTab = targetAlias
                          ? view?.state.tabs.find(
                              (candidate) =>
                                candidate.tabId === targetAlias.hostTabId,
                            )
                          : undefined;
                        if (
                          destinationTab?.type !== "terminal" ||
                          !targetAlias ||
                          targetHostTab?.layout.kind !== "pane" ||
                          targetHostTab.layout.pane.paneId !==
                            targetAlias.hostPaneId
                        )
                          return t(
                            "Shared terminals can move only into a single-pane shared tab.",
                          );
                        const targetAfterMove = moved.tabs.find(
                          (candidate) => candidate.id === destination.tabId,
                        );
                        if (
                          targetAfterMove?.type !== "terminal" ||
                          targetAfterMove.layout.type !== "split" ||
                          targetAfterMove.layout.axis !== "horizontal"
                        )
                          return t(
                            "This shared terminal move does not fit a horizontal split.",
                          );
                        return true;
                      },
                      canMove: (id, targetId, side) =>
                        sharedHostPaneMoveGate(
                          workspace.id,
                          id,
                          targetId,
                          side,
                        ),
                      onDrop: (id, destination) => {
                        const container = terminalLayout.current;
                        if (!container || settings.activeRef.current) return;
                        const source = sharedHostPaneOwnership(
                          workspace.id,
                          id,
                        );
                        if (source.kind === "pending") {
                          setError(source.reason);
                          return;
                        }
                        if (source.kind === "host") {
                          if (destination.type !== "tab") {
                            setError(
                              t(
                                "Shared terminals cannot move to a new tab yet.",
                              ),
                            );
                            return;
                          }
                          const target = workspace.tabs.find(
                            (candidate) => candidate.id === destination.tabId,
                          );
                          const view = sharedHostView.current;
                          const targetAlias = view?.aliases.find(
                            (alias) => alias.desktopTabId === destination.tabId,
                          );
                          const targetHostTab = targetAlias
                            ? view?.state.tabs.find(
                                (candidate) =>
                                  candidate.tabId === targetAlias.hostTabId,
                              )
                            : undefined;
                          if (
                            target?.type !== "terminal" ||
                            !targetAlias ||
                            targetHostTab?.layout.kind !== "pane" ||
                            targetHostTab.layout.pane.paneId !==
                              targetAlias.hostPaneId
                          ) {
                            setError(
                              t(
                                "Shared terminals can move only into a single-pane shared tab.",
                              ),
                            );
                            return;
                          }
                          void moveSharedHostPane(
                            workspace.id,
                            project.path,
                            id,
                            targetAlias.desktopPaneId,
                            "right",
                          ).catch((error) => setError(errorMessage(error)));
                          return;
                        }
                        change((state) =>
                          updateWorkspace(state, workspace.id, (current) =>
                            current.activeTabId === tab.id
                              ? movePaneToTab(
                                  current,
                                  tab.id,
                                  id,
                                  destination,
                                  {
                                    width: container.clientWidth,
                                    height: container.clientHeight,
                                  },
                                )
                              : current,
                          ),
                        );
                      },
                    }}
                    onMove={(id, targetId, side) => {
                      const container = terminalLayout.current;
                      if (!container) return;
                      const ownership = sharedHostPaneOwnership(
                        workspace.id,
                        id,
                      );
                      if (ownership.kind === "pending") {
                        setError(ownership.reason);
                        return;
                      }
                      if (ownership.kind === "host") {
                        void moveSharedHostPane(
                          workspace.id,
                          project.path,
                          id,
                          targetId,
                          side,
                        ).catch((error) => setError(errorMessage(error)));
                        return;
                      }
                      modifyTab((tab) => {
                        const layout = movePane(
                          tab.layout,
                          id,
                          targetId,
                          side,
                          {
                            width: container.clientWidth,
                            height: container.clientHeight,
                          },
                        );
                        return layout === tab.layout
                          ? tab
                          : { ...tab, layout, activePaneId: id };
                      }, true);
                    }}
                    onClosePane={closePane}
                    projectPath={project.path}
                    workspaceId={workspace.id}
                    onThreadChange={(id, change) => changeThread(id, change)}
                    onPluginState={(id, value) =>
                      change((state) => updatePluginPanel(state, id, value))
                    }
                    onFilePosition={(id, position) =>
                      change((state) => updateFilePosition(state, id, position))
                    }
                    onPreviewView={(id, view) =>
                      change((state) => updateFilePreviewView(state, id, view))
                    }
                    onPreviewResize={(id, ratio) =>
                      change((state) =>
                        updateFilePreviewRatio(state, id, ratio),
                      )
                    }
                    onOpenFile={(root, relative) =>
                      void openFile(relative, root)
                    }
                    onKeepActivePane={async () => {
                      const kept = allPanes.find(
                        (pane) => pane.id === tab.activePaneId,
                      )!;
                      const removed = allPanes.filter(
                        (pane) => pane.id !== kept.id,
                      );
                      const closeIds = new Set(removed.map((pane) => pane.id));
                      if (
                        !(await closeGuard.confirm(
                          closeIds,
                          removed
                            .filter((pane) => pane.type === "terminal")
                            .map((pane) => pane.id),
                        ))
                      )
                        return;

                      if (
                        !(await prepareAndroidRemoval(
                          new Set(removed.map((pane) => pane.id)),
                        ))
                      )
                        return;
                      closeWorkspaceTerminals(
                        removed
                          .filter((pane) => pane.type === "terminal")
                          .map((pane) => pane.id),
                        workspace.id,
                      );
                      const removedIds = new Set(
                        removed.map((pane) => pane.id),
                      );
                      modifyTab((tab) => {
                        let layout = tab.layout;
                        for (const id of removedIds) {
                          const next = removePane(layout, id);
                          if (next) layout = next;
                        }
                        return { ...tab, layout };
                      });
                      setPaneNotice("");
                    }}
                    onResize={(id, ratio) =>
                      modifyTab((tab) => ({
                        ...tab,
                        layout: resizeSplit(tab.layout, id, ratio),
                      }))
                    }
                  />
                </div>
              )}
            </main>
          </div>
          <footer
            className="statusbar"
            data-settings-hidden={settings.active || undefined}
          >
            {workspaceToggle}
            <MicStatusButton
              target={dictationTarget}
              side={session.sidebarSides.git}
            />
            {sidebarPanels.map((panel) => (
              <div
                key={panel}
                className="status-panel-control"
                data-side={session.sidebarSides[panel]}
              >
                <SidebarToggle
                  panel={panel}
                  className={panel === "git" ? "branch-status" : "icon-button"}
                  side={session.sidebarSides[panel]}
                  active={sidebarOpen(panel)}
                  title={
                    panel === "files"
                      ? shortcutTitle(
                          t("Toggle file explorer"),
                          bindings.toggleExplorer,
                        )
                      : shortcutTitle(
                          t("Toggle source control"),
                          bindings.toggleSourceControl,
                        )
                  }
                  onToggle={() =>
                    change((state) => toggleSidebar(state, panel))
                  }
                  onMove={(side) =>
                    change((state) => moveSidebar(state, panel, side))
                  }
                >
                  {panel === "git" ? (
                    <>
                      <GitBranch size={12} />
                      {git.repositories.length === 0
                        ? t("Source Control")
                        : git.repositories.length === 1
                          ? git.repositories[0].branch
                          : tp(
                              git.repositories.length,
                              "{count} repository",
                              "{count} repositories",
                            )}
                      {totalGitChanges > 0 && (
                        <span className="count-badge">{totalGitChanges}</span>
                      )}
                    </>
                  ) : undefined}
                </SidebarToggle>
              </div>
            ))}
            <div
              className="status-panel-control"
              data-side={session.terminalOverviewSide}
            >
              <SidebarToggle
                panel="terminalOverview"
                side={session.terminalOverviewSide}
                title={shortcutTitle(
                  t("Toggle terminal overview"),
                  bindings.terminalOverview,
                )}
                active={tab.type === "terminal" && terminalOverview}
                disabled={tab.type !== "terminal" || !panes(tab.layout).length}
                onToggle={() => setTerminalOverview((shown) => !shown)}
                onMove={(side) =>
                  change((state) => ({ ...state, terminalOverviewSide: side }))
                }
              />
            </div>
            {pluginSidebarToggles}
            <Slot name="statusbar" />
            {cliIntegrations.bar}
            {/* Updates run in a local terminal: not offered for a shared Host's projects. */}
            {!sharedHostBackend && cliUpdates.bar}
            {sharedHostBackend &&
              sharedWorkspaceStreamStatus?.workspaceId === workspace.id && (
                <span
                  className="remote-workspace-status"
                  role="status"
                  aria-live="polite"
                  title={sharedWorkspaceStreamStatus.message}
                >
                  <span className="remote-workspace-status-label">
                    {sharedWorkspaceStreamStatus.message ??
                      t("Workspace connection lost · reconnecting…")}
                  </span>
                </span>
              )}
            <span className="status-spacer" />
            {editorDocument && (
              <FileEditorStatus
                key={editorDocument.path}
                document={editorDocument}
              />
            )}
          </footer>
          {docking && (
            <Modal
              title={
                docking.mode === "movePanel"
                  ? t("Move active panel")
                  : t("Dock current tab")
              }
              onClose={() => setDocking(null)}
            >
              <form
                className="dialog-form dialog-layout"
                onSubmit={(event) => {
                  event.preventDefault();
                  const element =
                    terminalLayout.current ??
                    document.querySelector<HTMLElement>(".terminal-stage");
                  if (!element) return;
                  const size = {
                    width: element.clientWidth,
                    height: element.clientHeight,
                  };
                  if (docking.mode === "movePanel" && tab.type === "terminal") {
                    const ownership = sharedHostPaneOwnership(
                      workspace.id,
                      tab.activePaneId,
                    );
                    if (ownership.kind === "pending") {
                      setError(ownership.reason);
                      return;
                    }
                    if (ownership.kind === "host") {
                      const gate = sharedHostPaneMoveGate(
                        workspace.id,
                        tab.activePaneId,
                        docking.target,
                        docking.side,
                      );
                      if (gate !== true) {
                        setError(
                          typeof gate === "string"
                            ? gate
                            : t("This shared terminal move is unavailable."),
                        );
                        return;
                      }
                      void moveSharedHostPane(
                        workspace.id,
                        project.path,
                        tab.activePaneId,
                        docking.target,
                        docking.side,
                      )
                        .then(() => setDocking(null))
                        .catch((error) => setError(errorMessage(error)));
                      return;
                    }
                  }
                  if (docking.mode === "dockTab" && tab.type === "terminal") {
                    const sourceHostPanes = layoutPanes(tab.layout).filter(
                      (pane) =>
                        pane.type === "terminal" && !isAgentTerminal(pane.id),
                    );
                    if (sourceHostPanes.length) {
                      const view = sharedHostView.current;
                      const targetTab = workspace.tabs.find(
                        (candidate) => candidate.id === docking.target,
                      );
                      const targetAlias =
                        targetTab?.type === "terminal"
                          ? view?.aliases.find(
                              (alias) => alias.desktopTabId === targetTab.id,
                            )
                          : undefined;
                      const targetHostTab = targetAlias
                        ? view?.state.tabs.find(
                            (candidate) =>
                              candidate.tabId === targetAlias.hostTabId,
                          )
                        : undefined;
                      if (
                        sourceHostPanes.length !== 1 ||
                        layoutPanes(tab.layout).length !== 1 ||
                        docking.side === "top" ||
                        docking.side === "bottom" ||
                        !targetAlias ||
                        targetHostTab?.layout.kind !== "pane" ||
                        targetHostTab.layout.pane.paneId !==
                          targetAlias.hostPaneId
                      ) {
                        setError(
                          t(
                            "Shared tabs can merge only as one horizontal split between single-pane shared tabs.",
                          ),
                        );
                        return;
                      }
                      const proposed = mergeTabs(
                        workspace,
                        tab.id,
                        docking.target,
                        docking.side,
                        size,
                      );
                      if (proposed === workspace) {
                        setError(
                          t(
                            "The requested docking operation does not fit this layout.",
                          ),
                        );
                        return;
                      }
                      void moveSharedHostPane(
                        workspace.id,
                        project.path,
                        sourceHostPanes[0].id,
                        targetAlias.desktopPaneId,
                        docking.side,
                      )
                        .then(() => setDocking(null))
                        .catch((error) => setError(errorMessage(error)));
                      return;
                    }
                  }
                  const next =
                    docking.mode === "dockTab"
                      ? mergeTabs(
                          workspace,
                          tab.id,
                          docking.target,
                          docking.side,
                          size,
                          defaultProfileId,
                        )
                      : tab.type === "terminal"
                        ? (() => {
                            const layout = movePane(
                              tab.layout,
                              tab.activePaneId,
                              docking.target,
                              docking.side,
                              size,
                            );
                            return layout === tab.layout
                              ? workspace
                              : {
                                  ...workspace,
                                  tabs: workspace.tabs.map((t) =>
                                    t.id === tab.id ? { ...tab, layout } : t,
                                  ),
                                };
                          })()
                        : workspace;
                  if (next === workspace) {
                    setError(
                      t(
                        "The requested docking operation does not fit this layout.",
                      ),
                    );
                    return;
                  }
                  change(
                    (state) => updateWorkspace(state, workspace.id, () => next),
                    true,
                  );
                  setDocking(null);
                }}
              >
                <div className="dialog-content">
                  <label>
                    {t("Target")}
                    <Select
                      aria-label={t("Docking target")}
                      value={docking.target}
                      onChange={(target) => setDocking({ ...docking, target })}
                      options={
                        docking.mode === "dockTab"
                          ? workspace.tabs
                              .filter((t) => isPanelTab(t) && t.id !== tab.id)
                              .map((t) => ({ value: t.id, label: tabTitle(t) }))
                          : tab.type === "terminal"
                            ? layoutPanes(tab.layout)
                                .filter((p) => p.id !== tab.activePaneId)
                                .map((p, index) => ({
                                  value: p.id,
                                  label: `${p.type} ${index + 1}${"title" in p ? ` · ${p.title}` : ""}`,
                                }))
                            : []
                      }
                    />
                  </label>
                  <label>
                    {t("Position")}
                    <Select
                      aria-label={t("Docking position")}
                      value={docking.side}
                      onChange={(side) =>
                        setDocking({ ...docking, side: side as TabDropSide })
                      }
                      options={[
                        { value: "left", label: t("Left") },
                        { value: "right", label: t("Right") },
                        { value: "top", label: t("Top") },
                        { value: "bottom", label: t("Bottom") },
                      ]}
                    />
                  </label>
                </div>
                <div className="dialog-actions">
                  <button
                    type="button"
                    className="button"
                    onClick={() => setDocking(null)}
                  >
                    {t("Cancel")}
                  </button>
                  <button className="button button-primary" type="submit">
                    {t("Dock")}
                  </button>
                </div>
              </form>
            </Modal>
          )}
          {commandPicker && (
            <CommandPicker
              settingsActive={settings.active}
              onClose={() => setCommandPicker(false)}
              onBuiltin={(id) => {
                setCommandPicker(false);
                executeBuiltin.current(id);
              }}
              onError={setError}
            />
          )}
          {dialog && (
            <AppDialog dialog={dialog} onClose={() => setDialog(null)} />
          )}
          {projectSourceDialog}
          {updater.dialog}
          {closeGuard.dialog}
          {gitApproval.dialog}
          {stoppingForClose && (
            <Modal
              protectTheme
              title={t("Preparing to close")}
              className="close-progress-dialog"
              descriptionId={closeDescriptionId}
              initialFocus={cancelCloseButton}
              onClose={requestCancelClose}
            >
              <div className="dialog-layout">
                <div
                  className="dialog-content close-progress-body"
                  role="status"
                >
                  <span className="close-progress-spinner" aria-hidden="true" />
                  <div id={closeDescriptionId}>
                    <p>
                      {stoppingForClose === "cancelling"
                        ? t(
                            "Cancelling close. Waiting for current operations to finish.",
                          )
                        : t("Finishing pending operations before closing.")}
                    </p>
                    <p className="close-progress-hint">
                      {stoppingForClose === "cancelling"
                        ? t("Stopped phones will stay stopped.")
                        : t(
                            "Android phones will stop safely and keep their data.",
                          )}
                    </p>
                  </div>
                </div>
                <div className="dialog-actions close-progress-actions">
                  <button
                    ref={cancelCloseButton}
                    type="button"
                    className="button"
                    disabled={stoppingForClose === "cancelling"}
                    onClick={requestCancelClose}
                  >
                    {stoppingForClose === "cancelling"
                      ? t("Cancelling…")
                      : t("Cancel closing")}
                  </button>
                </div>
              </div>
            </Modal>
          )}

          {agentNotifications.dialog}
        </div>
      </SlotProvider>
    </HostContext.Provider>
  );
}

function AppDialog({
  dialog,
  onClose,
}: {
  dialog: Dialog;
  onClose: () => void;
}) {
  useT();
  const nameInput = useRef<HTMLInputElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const [value, setValue] = useState(
    dialog.type === "name"
      ? dialog.initial
      : dialog.type === "environment"
        ? dialog.selected
        : "",
  );
  return (
    <Modal
      protectTheme={dialog.type === "confirm" || dialog.type === "environment"}
      title={dialog.title}
      tone={
        dialog.type === "confirm" || dialog.type === "environment"
          ? "warning"
          : undefined
      }
      onClose={onClose}
      wide={dialog.type === "preview"}
      initialFocus={
        dialog.type === "name"
          ? nameInput
          : dialog.type === "confirm"
            ? confirmButton
            : undefined
      }
    >
      {dialog.type === "preview" ? (
        <div className="dialog-layout">
          <div className="dialog-content">
            <pre className="file-preview">
              {dialog.content || t("(empty file)")}
            </pre>
          </div>
        </div>
      ) : (
        <form
          className="dialog-form dialog-layout"
          onSubmit={(event) => {
            event.preventDefault();
            if (dialog.type === "name") {
              if (!value.trim()) return;
              dialog.submit(value.trim());
            } else if (dialog.type === "environment") {
              if (
                !dialog.profiles.some((profile) => profile.id === value) ||
                value === dialog.selected
              )
                return;
              dialog.submit(value);
            } else dialog.submit();
            onClose();
          }}
        >
          <div className="dialog-content">
            {dialog.type === "name" ? (
              <label>
                {t("Name")}
                <input
                  ref={nameInput}
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                  maxLength={120}
                />
              </label>
            ) : dialog.type === "environment" ? (
              <>
                <label>
                  {t("Terminal environment")}
                  <Select
                    autoFocus
                    aria-label={t("Terminal environment")}
                    value={value}
                    onChange={setValue}
                    options={[
                      ...(!dialog.profiles.some(
                        (profile) => profile.id === dialog.selected,
                      )
                        ? [
                            {
                              value: dialog.selected,
                              label: t("Unavailable environment"),
                              disabled: true,
                            },
                          ]
                        : []),
                      ...dialog.profiles.map((profile) => ({
                        value: profile.id,
                        label: profile.distro
                          ? profile.name
                          : t("Local · {name}", { name: profile.name }),
                      })),
                    ]}
                  />
                </label>
                <p>
                  {t(
                    "Changing the environment restarts all terminals in this tab in the project folder.",
                  )}
                </p>
              </>
            ) : (
              <p>{dialog.text}</p>
            )}
          </div>
          <div className="dialog-actions">
            <button type="button" className="button" onClick={onClose}>
              {t("Cancel")}
            </button>
            <button
              ref={confirmButton}
              className={`button button-primary${dialog.type === "confirm" ? " button-danger" : ""}`}
              disabled={
                dialog.type === "name"
                  ? !value.trim()
                  : dialog.type === "environment" &&
                    (!value || value === dialog.selected)
              }
            >
              {dialog.type === "name"
                ? t("Save")
                : dialog.type === "environment"
                  ? t("Restart terminals")
                  : t("Continue")}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
