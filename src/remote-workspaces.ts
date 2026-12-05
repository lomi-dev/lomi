import { useEffect, useRef, useState } from "react";
import { api, native } from "./api";
import { panes, tabTitle } from "./model";
import type {
  AppInfo,
  Layout,
  Session,
  ShellProfile,
  TerminalTab,
} from "./model";
import { runningTerminal } from "./terminal-runtime";
import { t } from "./i18n";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  importSharedWorkspace,
  setSharedHostWorkspaceSharing,
  sharedHostLoginPresentation,
  sharedHostLoginStatus,
  sharedHostRunning,
  sharedHostSignIn,
  sharedHostStatus,
  hostLayoutSignature,
  layoutSignature,
  localTabEntries,
  sharedHostLayout,
  sharedHostChatTabs,
  sharedHostWorkspaceBindings,
  sharedHostWorkspaces,
} from "./shared-host";
import { planChatTabs } from "./shared-chat-tabs";
import type { ChatTabMap, ChatTabPlan } from "./shared-chat-tabs";
import type {
  HostLayoutTab,
  SharedHostDesktopUncertaintyWarning,
  SharedTerminal,
} from "./shared-host";
import type { RemoteState } from "./remote-workspace-domain";
export type { RemoteState } from "./remote-workspace-domain";

/** Error text for the UI: a bare code from the local Host (LOCAL_DEADLINE, …) gets a sentence. */
const errorText = (cause: unknown) => {
  const message = cause instanceof Error ? cause.message : String(cause);
  return /^[A-Z][A-Z_]+$/.test(message)
    ? t("The local Host did not answer. Try again in a moment.")
    : message;
};

// The device code of the embedded Host's running sign-in, shown until it is approved.
let signInCode: string | undefined;
// Per shared workspace, the tabs both this app and the Host showed after the last refresh: a
// side that differs from it changed since, which tells whose change to apply to the other.
const lastSync = new Map<string, string>();
// Per shared workspace, the chat tabs (tab id to thread) both sides showed after the last sync.
const lastChatTabs = new Map<string, ChatTabMap>();
// Shared workspaces whose Host has no chat tabs: they keep their local chat tabs.
const noChatTabs = new Set<string>();
/** What a sync changes in the local chat tabs of a workspace. */
export type HostChatTabChange = Pick<ChatTabPlan, "remove" | "set"> & {
  add: [string, string | null][];
};

/** A terminal tab's running terminals in layout order, each with the terminal it follows, so
 * the Host (and every device) shows the same tabs and splits. */
export function tabTerminals(tab: TerminalTab): SharedTerminal[] {
  const shared: SharedTerminal[] = [];
  const tabName = tabTitle(tab);
  // Returns the last running terminal of `layout`; later ones split from it.
  const visit = (
    layout: Layout,
    anchor?: Pick<SharedTerminal, "nextTo" | "axis">,
  ): string | undefined => {
    if (layout.type === "split") {
      const last = visit(layout.first, anchor);
      return (
        visit(
          layout.second,
          last ? { nextTo: last, axis: layout.axis } : anchor,
        ) ?? last
      );
    }
    const runtime =
      layout.type === "terminal" ? runningTerminal(layout.id) : undefined;
    const id =
      runtime && runtime.getSnapshot().status !== "exited"
        ? runtime.sessionId
        : undefined;
    if (id) shared.push({ id, tabId: tab.id, tabName, ...anchor });
    return id;
  };
  visit(tab.layout);
  return shared;
}

/**
 * Keeps a shared workspace's standalone chat tabs equal to the Host's list (`chat.tabs.*`).
 * shortcut: thread panes inside terminal split layouts are not synchronized, only
 * standalone thread tabs; extend when chat panes become shareable.
 */
async function syncChatTabs(
  id: string,
  hostWorkspaceId: string,
  current: { current: Session | undefined },
  apply: (change: HostChatTabChange) => void,
) {
  if (noChatTabs.has(id)) return;
  const workspace = current.current?.projects
    .flatMap((project) => project.workspaces)
    .find((candidate) => candidate.id === id);
  if (!workspace) return;
  const local: ChatTabMap = new Map(
    workspace.tabs.flatMap((tab) =>
      tab.type === "thread" ? [[tab.id, tab.threadId] as const] : [],
    ),
  );
  let tabs;
  try {
    tabs = await sharedHostChatTabs(hostWorkspaceId, {
      method: "chat.tabs.list",
      params: {},
    });
  } catch (cause) {
    const code = cause instanceof Error ? cause.message : "";
    if (code === "INVALID_ARGUMENT" || code === "UNSUPPORTED_CAPABILITY")
      noChatTabs.add(id);
    throw cause;
  }
  const plan = planChatTabs(
    lastChatTabs.get(id),
    local,
    new Map(tabs.map((tab) => [tab.tabId, tab.threadId])),
  );
  const operationId = () => crypto.randomUUID();
  for (const [tabId, threadId] of plan.open)
    tabs = await sharedHostChatTabs(hostWorkspaceId, {
      method: "chat.tab.open",
      params: { operationId: operationId(), tabId, threadId },
    });
  for (const [tabId, threadId] of plan.bind)
    tabs = await sharedHostChatTabs(hostWorkspaceId, {
      method: "chat.tab.bind",
      params: { operationId: operationId(), tabId, threadId },
    });
  for (const tabId of plan.close)
    tabs = await sharedHostChatTabs(hostWorkspaceId, {
      method: "chat.tab.close",
      params: { operationId: operationId(), tabId },
    });
  if (plan.add.length + plan.remove.length + plan.set.length > 0)
    apply({ add: plan.add, remove: plan.remove, set: plan.set });
  lastChatTabs.set(id, new Map(tabs.map((tab) => [tab.tabId, tab.threadId])));
}

export function useRemoteWorkspaces(
  _session: Session | undefined,
  current: { current: Session | undefined },
  _profiles: ShellProfile[] | undefined,
  relocateWorkspaceRoot: (
    workspaceId: string,
    previousRootPath: string,
    rootPath: string,
  ) => void | Promise<void>,
  workspaceBackend: AppInfo["workspaceBackend"] | undefined,
  /** The build can share local workspaces through the Host embedded in the app. */
  embeddedSharing = false,
  /** The signed-in desktop account the embedded Host must belong to. */
  accountId: string | undefined = undefined,
  /** Rebuilds the workspace's terminal tabs as the Host shows them. */
  applyHostLayout: (
    workspaceId: string,
    tabs: HostLayoutTab[],
  ) => void = () => {},
  /** Starts the shells of terminal panes not shown yet, so every tab is shared. */
  startTerminals: (workspaceId: string) => Promise<void> = async () => {},
  /** Adds, removes and binds the workspace's chat tabs as the Host shows them. */
  applyHostChatTabs: (
    workspaceId: string,
    change: HostChatTabChange,
  ) => void = () => {},
) {
  const [state, setState] = useState<RemoteState>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string>();
  const [uncertaintyWarnings, setUncertaintyWarnings] = useState<
    SharedHostDesktopUncertaintyWarning[]
  >([]);
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const legacyHost = workspaceBackend === "shared-host";
  const available = native && (legacyHost || embeddedSharing);
  const disabledReason = !native
    ? "Remote sharing requires the Lomi desktop app."
    : !available
      ? "Remote is disabled in this version of Lomi."
      : "Remote sharing status is unavailable.";

  // Signing out (or losing Remote) ends every share; the Host stops, local work stays.
  const wasAvailable = useRef(false);
  useEffect(() => {
    if (wasAvailable.current && !available && native && !legacyHost)
      void api("shared_host_stop_all").catch(() => {});
    wasAvailable.current = available;
  }, [available, legacyHost]);

  useEffect(() => {
    if (!available) {
      setState(undefined);
      setError("");
      setBusy(undefined);
      setUncertaintyWarnings([]);
      refreshRef.current = async () => {};
      return;
    }
    let alive = true;
    let refreshing = false;
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        // The embedded Host runs only while something is shared; polling must not start it.
        if (!legacyHost && !(await sharedHostRunning())) {
          if (alive)
            setState({
              qualified: true,
              enabled: false,
              message: null,
              workspaces: [],
            });
          return;
        }
        const workspaceIds =
          current.current?.projects.flatMap((project) =>
            project.workspaces.map((workspace) => workspace.id),
          ) ?? [];
        let bindingResponse = await sharedHostWorkspaceBindings(workspaceIds);
        if (!alive) return;
        setUncertaintyWarnings(bindingResponse.uncertaintyWarnings);
        if (!bindingResponse.bindings)
          throw new Error(
            bindingResponse.bindingError ??
              "The local Host workspace bindings are unavailable.",
          );
        let bindingList = bindingResponse.bindings;
        const projectRoots = new Map(
          current.current?.projects.flatMap((project) =>
            project.workspaces.map(
              (workspace) =>
                [
                  workspace.id,
                  { projectId: project.id, path: project.path },
                ] as const,
            ),
          ) ?? [],
        );
        const relocatedProjects = new Set<string>();
        for (const binding of bindingList) {
          if (binding.state === "active") {
            const project = projectRoots.get(binding.workspaceId);
            if (!project || project.path === binding.rootPath) continue;
            const relocationKey = JSON.stringify([
              project.projectId,
              project.path,
              binding.rootPath,
            ]);
            if (relocatedProjects.has(relocationKey)) continue;
            relocatedProjects.add(relocationKey);
            await relocateWorkspaceRoot(
              binding.workspaceId,
              project.path,
              binding.rootPath,
            );
          }
        }
        const activeProject = current.current?.projects.find(
          (project) => project.id === current.current?.activeProjectId,
        );
        const activeWorkspace = activeProject?.workspaces.find(
          (workspace) => workspace.id === activeProject.activeWorkspaceId,
        );
        const activeBinding = bindingList.find(
          (binding) => binding.workspaceId === activeWorkspace?.id,
        );
        if (
          activeProject &&
          activeWorkspace &&
          activeBinding?.state === "missing" &&
          !activeBinding.previousRootPath
        ) {
          await importSharedWorkspace(
            activeWorkspace.id,
            activeWorkspace.name,
            activeProject.path,
          );
          bindingResponse = await sharedHostWorkspaceBindings(
            current.current?.projects.flatMap((project) =>
              project.workspaces.map((workspace) => workspace.id),
            ) ?? [],
          );
          setUncertaintyWarnings(bindingResponse.uncertaintyWarnings);
          if (!bindingResponse.bindings)
            throw new Error(
              bindingResponse.bindingError ??
                "The local Host workspace bindings are unavailable.",
            );
          bindingList = bindingResponse.bindings;
        }
        const localByCanonical = new Map(
          bindingList.flatMap((binding) =>
            binding.state === "active"
              ? [[binding.canonicalWorkspaceId, binding.workspaceId] as const]
              : [],
          ),
        );
        const [hostStatus, hostWorkspaces] = await Promise.all([
          sharedHostStatus(),
          sharedHostWorkspaces(),
        ]);
        if (!alive) return;
        setUncertaintyWarnings(bindingResponse.uncertaintyWarnings);
        setState({
          qualified: true,
          enabled: hostStatus.sharing === "enabled",
          message: null,
          workspaces: hostWorkspaces.map((workspace) => ({
            id:
              localByCanonical.get(workspace.workspaceId) ??
              workspace.workspaceId,
            name: workspace.name,
            shared: workspace.sharing === "enabled",
            message: null,
          })),
        });
        // Sharing is recorded locally; other devices see it once the Host is signed in.
        const login =
          !legacyHost &&
          hostWorkspaces.some((workspace) => workspace.sharing === "enabled")
            ? await sharedHostLoginStatus()
            : null;
        if (login?.phase === "awaitingApproval" && !signInCode)
          signInCode = (await sharedHostLoginPresentation()).userCode;
        if (!alive) return;
        setError(
          !login || login.phase === "ready"
            ? ""
            : login.phase === "awaitingApproval" && signInCode
              ? t(
                  "Confirm the code {code} in your browser to finish sharing.",
                  { code: signInCode },
                )
              : t(
                  "Connecting the shared workspace. If your browser did not open, share it again.",
                ),
        );
        // A shared workspace shows the same tabs here as on every other device.
        for (const workspace of hostWorkspaces) {
          if (workspace.sharing !== "enabled") continue;
          const id =
            localByCanonical.get(workspace.workspaceId) ??
            workspace.workspaceId;
          if (legacyHost) continue;
          await startTerminals(id);
          const terminals = workspaceTerminals(id);
          const localSignature = layoutSignature(localTabEntries(terminals));
          const last = lastSync.get(id);
          // Only this app changed its tabs: the Host follows. Otherwise the Host wins.
          const push =
            last !== undefined &&
            localSignature !== last &&
            hostLayoutSignature(await sharedHostLayout(id)) === last;
          // Terminals opened here are always shared; the Host also drops ended panes.
          await api("shared_host_adopt_terminals", {
            workspaceId: id,
            terminals,
            push,
          });
          const host = await sharedHostLayout(id);
          const hostSignature = hostLayoutSignature(host);
          if (!alive) return;
          // A terminal that ended here (closed on another device) is not compared: drop it.
          const ended = (
            current.current?.projects
              .flatMap((project) => project.workspaces)
              .find((candidate) => candidate.id === id)?.tabs ?? []
          ).some(
            (tab) =>
              tab.type === "terminal" &&
              panes(tab.layout).some(
                (pane) =>
                  runningTerminal(pane.id)?.getSnapshot().status === "exited",
              ),
          );
          if (hostSignature === localSignature && !ended)
            lastSync.set(id, hostSignature);
          // A push the Host could not mirror exactly: its arrangement wins next time.
          else if (push) lastSync.set(id, localSignature);
          else {
            applyHostLayout(id, host);
            lastSync.set(id, hostSignature);
          }
          try {
            await syncChatTabs(id, workspace.workspaceId, current, (change) =>
              applyHostChatTabs(id, change),
            );
          } catch {
            // Chat tabs retry on the next refresh; terminals are unaffected.
          }
        }
      } catch (cause) {
        if (alive) {
          setState(undefined);
          setError(errorText(cause));
        }
      } finally {
        refreshing = false;
      }
    };
    refreshRef.current = refresh;
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => {
      alive = false;
      clearInterval(timer);
      if (refreshRef.current === refresh) refreshRef.current = async () => {};
    };
  }, [
    available,
    legacyHost,
    current,
    _session,
    relocateWorkspaceRoot,
    applyHostLayout,
    startTerminals,
    applyHostChatTabs,
  ]);

  const workspaceTerminals = (workspaceId: string) =>
    (
      current.current?.projects
        .flatMap((project) => project.workspaces)
        .find((workspace) => workspace.id === workspaceId)?.tabs ?? []
    ).flatMap((tab) => (tab.type === "terminal" ? tabTerminals(tab) : []));

  const share = async (workspaceId: string, shared: boolean) => {
    if (!available) return;
    const session = current.current;
    const project = session?.projects.find((candidate) =>
      candidate.workspaces.some((workspace) => workspace.id === workspaceId),
    );
    const workspace = project?.workspaces.find(
      (candidate) => candidate.id === workspaceId,
    );
    if (!project || !workspace) {
      setError("The workspace was closed.");
      return;
    }
    setBusy(workspaceId);
    setError("");
    try {
      const bindings = await sharedHostWorkspaceBindings([workspace.id]);
      setUncertaintyWarnings(bindings.uncertaintyWarnings);
      if (!bindings.bindings)
        throw new Error(
          bindings.bindingError ??
            "The local Host workspace bindings are unavailable.",
        );
      const binding = bindings.bindings.find(
        (candidate) => candidate.workspaceId === workspace.id,
      );
      if (!binding)
        throw new Error(
          "The workspace has no authoritative local Host binding.",
        );
      if (binding.state === "retired")
        throw new Error(
          "The local Host retired this workspace. Its local project and drafts are preserved.",
        );
      if (binding.state === "pending")
        throw new Error(
          "The local Host is still resolving this workspace binding.",
        );
      if (binding.state === "missing") {
        if (binding.previousRootPath)
          throw new Error(
            "The local Host no longer has this imported workspace. Its local project and drafts are preserved.",
          );
        await importSharedWorkspace(workspace.id, workspace.name, project.path);
      }
      // Running terminals keep their sessions and output when the workspace is shared; tabs
      // not visited yet start their shells, so every tab is shared.
      if (shared && !legacyHost) await startTerminals(workspace.id);
      const terminals = workspaceTerminals(workspace.id);
      // Like the CLI: no setup step, only the approval in the browser the owner is signed in.
      // Checked before sharing, so nothing is published under another account's Host.
      const presentation =
        shared && !legacyHost && accountId
          ? await sharedHostSignIn(accountId)
          : null;
      await setSharedHostWorkspaceSharing(workspace.id, shared, terminals);
      // Sharing made the Host follow this app's tabs; from now on both sides are compared.
      lastSync.delete(workspace.id);
      lastChatTabs.delete(workspace.id);
      noChatTabs.delete(workspace.id);
      if (shared && !legacyHost) {
        if (presentation) {
          signInCode = presentation.userCode;
          const url = new URL(presentation.verificationUrl);
          url.searchParams.set("user_code", presentation.userCode);
          await openUrl(url.toString());
        }
      }
      await refreshRef.current();
    } catch (cause) {
      setState(undefined);
      setError(errorText(cause));
    } finally {
      setBusy(undefined);
    }
  };

  const acknowledgeUncertaintyWarning = async (
    warning: SharedHostDesktopUncertaintyWarning,
  ) => {
    if (!available) return;
    try {
      const workspaceIds =
        current.current?.projects.flatMap((project) =>
          project.workspaces.map((workspace) => workspace.id),
        ) ?? [];
      const response = await sharedHostWorkspaceBindings(workspaceIds, {
        operationId: warning.operationId,
        requestHash: warning.requestHash,
      });
      setUncertaintyWarnings(response.uncertaintyWarnings);
      if (response.bindings) await refreshRef.current();
      else {
        setState(undefined);
        setError(response.bindingError ?? "The local Host is unavailable.");
      }
    } catch (cause) {
      setState(undefined);
      setError(errorText(cause));
    }
  };

  // Sharing ends with the app; on launch the owner chooses whether to resume it.
  const [resumeIds, setResumeIds] = useState<string[]>([]);
  useEffect(() => {
    if (!available || legacyHost) return;
    let alive = true;
    void (async () => {
      const [ids, running] = await Promise.all([
        api<string[]>("shared_host_resume_candidates"),
        sharedHostRunning(),
      ]);
      const open = new Set(
        current.current?.projects.flatMap((project) =>
          project.workspaces.map((workspace) => workspace.id),
        ) ?? [],
      );
      if (alive && !running) setResumeIds(ids.filter((id) => open.has(id)));
    })().catch(() => {});
    return () => {
      alive = false;
    };
    // Once per sign-in, not on every session change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available, legacyHost]);
  const resume = async () => {
    const ids = resumeIds;
    setResumeIds([]);
    for (const id of ids) await share(id, true);
  };
  const declineResume = async () => {
    setResumeIds([]);
    await api("shared_host_forget_shared").catch(() => {});
  };

  return {
    state: available ? state : undefined,
    error: available ? error : "",
    busy: available ? busy : undefined,
    share,
    resumeIds: available ? resumeIds : [],
    resume,
    declineResume,
    uncertaintyWarnings: available ? uncertaintyWarnings : [],
    acknowledgeUncertaintyWarning,
    available,
    disabledReason,
  };
}
