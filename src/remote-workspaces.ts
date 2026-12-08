import { useEffect, useRef, useState } from "react";
import { api, native } from "./api";
import { panes, tabTitle } from "./model";
import type { AppInfo, Layout, Session, TerminalTab } from "./model";
import { runningTerminal } from "./terminal-runtime";
import { t } from "./i18n";
import { hostLogoImage } from "./workspace-logo-sync";
import { listen } from "@tauri-apps/api/event";
import { WorkspaceStreamAssembler } from "@lomi/terminal-renderer-experimental/workspace-stream";
import {
  acknowledgeSharedWorkspaceStream,
  importSharedWorkspace,
  setSharedHostWorkspaceSharing,
  sharedHostChannel,
  sharedHostRpc,
  sharedHostStatus,
  sharedWorkspaceState,
  validateSharedWorkspaceFrame,
  hostLayoutSignature,
  layoutSignature,
  localTabEntries,
  sharedHostLayout,
  sharedHostChatTabs,
  sharedHostWorkspaceBindings,
  sharedHostWorkspaces,
} from "./shared-host";
import { planChatTabs } from "./shared-chat-tabs";
import {
  hostCycle,
  localByCanonicalId,
  type HostPairStatus,
} from "./remote-host-cycle";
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

// Per shared workspace, the tabs both this app and the Host showed after the last refresh: a
// side that differs from it changed since, which tells whose change to apply to the other.
const lastSync = new Map<string, string>();
// Per shared workspace, the picked logo last handed to the Host (id, data URL or ""): only changes are sent.
const sentLogos = new Map<string, string>();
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

/**
 * Calls `changed` whenever the Host's state of a shared workspace changes (its
 * `workspace.subscribe` stream), so tabs follow other devices without polling. Ends on
 * `stop()` or when the stream fails; the next share starts a new one.
 */
function watchWorkspace(
  localId: string,
  changed: () => void,
  failed: () => void,
) {
  let stopped = false;
  let assembler: WorkspaceStreamAssembler | undefined;
  let draining = false;
  const pending: string[] = [];
  const end = () => {
    if (stopped) return;
    stopped = true;
    assembler?.dispose();
    channel.onmessage = () => {};
  };
  const drain = async () => {
    if (draining || !assembler) return;
    draining = true;
    try {
      while (pending.length && !stopped) {
        const value = await assembler.push(pending.shift()!);
        if (!value || stopped) continue;
        await acknowledgeSharedWorkspaceStream(
          value.ack.data as unknown as Parameters<
            typeof acknowledgeSharedWorkspaceStream
          >[0],
        );
        if (value.state || value.event) changed();
      }
    } catch {
      end();
      failed();
    } finally {
      draining = false;
    }
  };
  const channel = sharedHostChannel((event) => {
    if (stopped) return;
    if (event.type === "transportLost") {
      end();
      failed();
      return;
    }
    if (event.value.stream !== "workspace") return;
    // Bounded like the Host's own window: a stalled reader gives up instead of growing.
    if (pending.length >= 1024) {
      end();
      failed();
      return;
    }
    pending.push(JSON.stringify(event.value.frame));
    void drain();
  });
  void (async () => {
    const { context } = await sharedWorkspaceState(localId);
    const metadata = await sharedHostRpc(
      { method: "workspace.subscribe", params: { context, cursor: null } },
      channel,
    );
    if (stopped) return;
    assembler = new WorkspaceStreamAssembler(
      context,
      metadata,
      validateSharedWorkspaceFrame,
    );
    await drain();
  })().catch(() => {
    end();
    failed();
  });
  return end;
}

export function useRemoteWorkspaces(
  _session: Session | undefined,
  current: { current: Session | undefined },
  relocateWorkspaceRoot: (
    workspaceId: string,
    previousRootPath: string,
    rootPath: string,
  ) => void | Promise<void>,
  workspaceBackend: AppInfo["workspaceBackend"] | undefined,
  /** Signed in: the embedded Host may share local workspaces to the paired device. */
  embeddedSharing = false,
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
  const [pair, setPair] = useState<HostPairStatus | null>(null);
  const [uncertaintyWarnings, setUncertaintyWarnings] = useState<
    SharedHostDesktopUncertaintyWarning[]
  >([]);
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const refreshing = useRef(false);
  const again = useRef(false);
  const legacyHost = workspaceBackend === "shared-host";
  const available = native && (legacyHost || embeddedSharing);
  const pairRef = useRef(pair);
  pairRef.current = pair;

  // The Host reports its pair on start, on every change and (`null`) when it stops.
  useEffect(() => {
    if (!native || legacyHost) return;
    let alive = true;
    const off = listen<HostPairStatus | null>("embedded-host-pair", (event) => {
      if (alive) setPair(event.payload);
    });
    return () => {
      alive = false;
      void off.then((stop) => stop());
    };
  }, [legacyHost]);

  const wasSharing = useRef(false);
  // Signed in: start the Host if it shared when the app last ran (it then reconciles).
  useEffect(() => {
    if (!native || legacyHost || !embeddedSharing) return;
    let alive = true;
    void api<boolean>("embedded_host_resume")
      .then((started) => {
        if (!alive || !started) return;
        // Resumed because it shared last time: losing access meanwhile stops it again.
        wasSharing.current = true;
        setPair((status) => status && { ...status });
      })
      .catch((cause) => alive && setError(errorText(cause)));
    return () => {
      alive = false;
    };
  }, [legacyHost, embeddedSharing]);

  // Access off, pair gone or signed out: unshare everything and stop the Host.
  useEffect(() => {
    if (!native || legacyHost) return;
    const cycle = hostCycle({
      signedIn: embeddedSharing,
      status: pair,
      wasSharing: wasSharing.current,
      open: [],
      shared: [],
    });
    wasSharing.current = cycle.sharing;
    if (cycle.stop)
      void api("shared_host_stop_all").catch((cause) =>
        setError(errorText(cause)),
      );
  }, [pair, embeddedSharing, legacyHost]);
  const sharing = legacyHost || (embeddedSharing && !!pair?.pair?.outgoing);

  // Workspace streams outlive refreshes; they end with sharing.
  const watchers = useRef(new Map<string, () => void>()).current;
  useEffect(() => {
    if (sharing) return;
    for (const stop of watchers.values()) stop();
    watchers.clear();
  }, [sharing, watchers]);

  useEffect(() => {
    if (!available || !sharing) {
      setState(undefined);
      setError("");
      setUncertaintyWarnings([]);
      refreshRef.current = async () => {};
      return;
    }
    let alive = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      // One refresh at a time across effect runs; a request meanwhile runs once more after.
      if (refreshing.current) {
        again.current = true;
        return;
      }
      // Not loaded yet: an empty list would unshare everything.
      if (!current.current) return;
      refreshing.current = true;
      clearTimeout(retry);
      try {
        const openIds = current.current.projects.flatMap((project) =>
          project.workspaces.map((workspace) => workspace.id),
        );
        const bindingResponse = await sharedHostWorkspaceBindings(openIds);
        if (!alive) return;
        setUncertaintyWarnings(bindingResponse.uncertaintyWarnings);
        if (!bindingResponse.bindings)
          throw new Error(
            bindingResponse.bindingError ??
              "The local Host workspace bindings are unavailable.",
          );
        const bindingList = bindingResponse.bindings;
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
        const localByCanonical = localByCanonicalId(bindingList, openIds);
        const hostStatus = await sharedHostStatus();
        let hostWorkspaces = await sharedHostWorkspaces();
        if (!alive) return;
        const localId = (hostId: string) =>
          localByCanonical.get(hostId) ?? hostId;
        // Every open workspace is shared, every closed one unshared (R5).
        if (!legacyHost) {
          const cycle = hostCycle({
            signedIn: true,
            status: pairRef.current,
            wasSharing: true,
            open: openIds,
            shared: hostWorkspaces
              .filter((workspace) => workspace.sharing === "enabled")
              .map((workspace) => localId(workspace.workspaceId)),
          });
          const failures: string[] = [];
          for (const id of cycle.share) {
            if (!alive) return;
            await share(id, true).catch((cause) =>
              failures.push(errorText(cause)),
            );
          }
          for (const id of cycle.unshare) {
            if (!alive) return;
            await setSharedHostWorkspaceSharing(id, false).catch((cause) =>
              failures.push(errorText(cause)),
            );
          }
          if (!alive) return;
          setError(failures[0] ?? "");
          if (failures.length) retry = setTimeout(() => void refresh(), 10_000);
          if (cycle.share.length + cycle.unshare.length > 0)
            hostWorkspaces = await sharedHostWorkspaces();
        }
        setState({
          qualified: true,
          enabled: hostStatus.sharing === "enabled",
          message: null,
          workspaces: hostWorkspaces.map((workspace) => ({
            id: localId(workspace.workspaceId),
            name: workspace.name,
            shared: workspace.sharing === "enabled",
            message: null,
          })),
        });
        // A shared workspace shows the same tabs here as on every other device.
        for (const workspace of hostWorkspaces) {
          if (workspace.sharing !== "enabled" || legacyHost) continue;
          const id = localId(workspace.workspaceId);
          if (!openIds.includes(id)) continue;
          watch(id);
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
            // Chat tabs retry on the next change; terminals are unaffected.
          }
        }
        for (const [id, stop] of watchers)
          if (!openIds.includes(id)) {
            stop();
            watchers.delete(id);
          }
      } catch (cause) {
        if (alive) {
          setState(undefined);
          setError(errorText(cause));
          // shortcut: one retry per failure after 10 s, no backoff; enough for a Host restart.
          retry = setTimeout(() => void refresh(), 10_000);
        }
      } finally {
        refreshing.current = false;
        if (again.current) {
          again.current = false;
          void refreshRef.current();
        }
      }
    };
    // shortcut: chat tabs opened on another device have no Host push, so a shared workspace
    // re-reads them every 5 s (coalesced refresh); drop the poll when the Host streams chat-tab events.
    const watch = (id: string) => {
      if (watchers.has(id)) return;
      watchers.set(
        id,
        watchWorkspace(
          id,
          // A change made on another device; refreshes coalesce.
          () => void refreshRef.current(),
          // A lost stream is opened again by the next refresh.
          () => {
            watchers.delete(id);
            if (alive) retry = setTimeout(() => void refresh(), 10_000);
          },
        ),
      );
    };
    refreshRef.current = refresh;
    void refresh();
    const poll = setInterval(() => {
      if (watchers.size) void refreshRef.current();
    }, 5_000);
    return () => {
      alive = false;
      clearTimeout(retry);
      clearInterval(poll);
      if (refreshRef.current === refresh) refreshRef.current = async () => {};
    };
    // `share` reads only refs and stable callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    available,
    sharing,
    legacyHost,
    current,
    _session,
    relocateWorkspaceRoot,
    applyHostLayout,
    startTerminals,
    applyHostChatTabs,
  ]);

  // The Host serves the owner's picked logo to the other devices: send it once per app run
  // and on every change; no pick (`image: null`) leaves the Host's automatic logo.
  useEffect(() => {
    if (!state || !sharing || legacyHost) return;
    const workspaces = _session?.projects.flatMap((p) => p.workspaces) ?? [];
    for (const { id, shared } of state.workspaces) {
      const appearance = workspaces.find((w) => w.id === id)?.appearance;
      const key = appearance?.logo ?? appearance?.image ?? "";
      if (!shared || sentLogos.get(id) === key) continue;
      sentLogos.set(id, key);
      void (async () => {
        const picked = appearance?.logo
          ? await api<string | null>("workspace_logo_read", {
              id: appearance.logo,
            })
          : null;
        await api("shared_host_set_workspace_logo", {
          workspaceId: id,
          image: hostLogoImage(picked ?? appearance?.image),
        });
      })().catch(() => sentLogos.delete(id)); // retried on the next refresh
    }
  }, [state, sharing, legacyHost, _session]);

  const workspaceTerminals = (workspaceId: string) =>
    (
      current.current?.projects
        .flatMap((project) => project.workspaces)
        .find((workspace) => workspace.id === workspaceId)?.tabs ?? []
    ).flatMap((tab) => (tab.type === "terminal" ? tabTerminals(tab) : []));

  /** Imports an open workspace into the Host if needed and shares it with its terminals. */
  const share = async (workspaceId: string, shared: boolean) => {
    const project = current.current?.projects.find((candidate) =>
      candidate.workspaces.some((workspace) => workspace.id === workspaceId),
    );
    const workspace = project?.workspaces.find(
      (candidate) => candidate.id === workspaceId,
    );
    if (!project || !workspace) return;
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
      throw new Error("The workspace has no authoritative local Host binding.");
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
      // The import also puts it on the Host's recent list the partner may reopen (D6).
      await importSharedWorkspace(workspace.id, workspace.name, project.path);
    }
    // Running terminals keep their sessions and output when the workspace is shared; tabs
    // not visited yet start their shells, so every tab is shared.
    if (shared) await startTerminals(workspace.id);
    await setSharedHostWorkspaceSharing(
      workspace.id,
      shared,
      workspaceTerminals(workspace.id),
    );
    // Sharing made the Host follow this app's tabs; from now on both sides are compared.
    lastSync.delete(workspace.id);
    lastChatTabs.delete(workspace.id);
    noChatTabs.delete(workspace.id);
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

  return {
    state: available ? state : undefined,
    error: available ? error : "",
    /** The embedded Host's pair while it runs. */
    pair,
    uncertaintyWarnings: available ? uncertaintyWarnings : [],
    acknowledgeUncertaintyWarning,
    available,
  };
}
