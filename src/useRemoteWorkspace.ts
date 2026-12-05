import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { t } from "./i18n";
import type { TabDropSide, Workspace } from "./model";
import { getCoreClient } from "./remote-core-instance";
import { remoteWorkspace, type RemotePane } from "./remote-workspace-model";
import {
  bindRemoteTerminal,
  closeTerminals,
  observeRemoteTerminalAgents,
  runningTerminal,
  unbindRemoteTerminals,
} from "./terminal-runtime";
import {
  tunnelFor,
  TunnelWorkspaceChannel,
  workspaceContext,
  type DirectoryWorkspace,
  type HostTunnel,
  type TunnelView,
} from "../../remote-web/src/core/tunnel";
import {
  newPane,
  rpcParams,
  runMutation,
  type Profiles,
  type Snapshot,
  type TerminalAction,
} from "../../remote-web/src/core/workbench-actions";
import { nextTerminalTabName } from "../../remote-web/src/remote-workbench";

export interface RemoteTarget {
  hostId: string;
  workspaceId: string;
  name: string;
  pinMismatch: boolean;
}

const idle: TunnelView = { phase: "idle", opens: 0 };
const noSubscribe = () => () => {};
const noView = () => idle;

/** The Host's directory entry of the workspace: it names the context every rpc carries. */
function directoryWorkspace(
  tunnel: HostTunnel,
  workspaceId: string,
  ms = 10_000,
): Promise<DirectoryWorkspace> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const view = tunnel.getView();
      const found = view.workspaces?.find((w) => w.id === workspaceId);
      if (found) {
        done();
        resolve(found);
      } else if (view.phase === "closed") {
        done();
        reject(new Error(view.reason ?? "CHANNEL_CLOSED"));
      }
    };
    const timer = setTimeout(() => {
      done();
      reject(new Error("DIRECTORY_TIMEOUT"));
    }, ms);
    const off = tunnel.subscribe(check);
    const done = () => {
      clearTimeout(timer);
      off();
    };
    check();
  });
}

/**
 * A remote workspace in the local workbench shell: the Host's `workspace.get` snapshot as
 * terminal tabs (never in the session), re-read on every directory change and after a
 * reconnect, with tab and pane actions sent as Host mutations one at a time. An
 * uncertain outcome is reported and never repeated.
 */
export function useRemoteWorkspace(target: RemoteTarget | undefined) {
  const core = getCoreClient();
  const hostId = target?.hostId;
  const workspaceId = target?.workspaceId;
  const pinMismatch = target?.pinMismatch ?? false;
  const name = useRef("");
  name.current = target?.name ?? "";
  const tunnel = useMemo(
    () =>
      hostId
        ? tunnelFor(core as unknown as Parameters<typeof tunnelFor>[0], hostId)
        : undefined,
    [core, hostId],
  );
  const view = useSyncExternalStore(
    tunnel?.subscribe ?? noSubscribe,
    tunnel?.getView ?? noView,
  );
  const [workspace, setWorkspace] = useState<Workspace>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const workspaceRef = useRef<Workspace>(undefined);
  const panes = useRef<RemotePane[]>([]);
  const snapshot = useRef<Snapshot>(undefined);
  const profiles = useRef<Profiles>(undefined);
  const rpcRef = useRef<TunnelWorkspaceChannel>(undefined);
  const handledOpens = useRef(0);
  const mutating = useRef(false);
  const reads = useRef(0);
  const key = hostId && workspaceId ? `${hostId}:${workspaceId}` : "";

  const publish = useCallback((next: Workspace) => {
    workspaceRef.current = next;
    setWorkspace(next);
  }, []);

  // Leaving the workspace closes its views; the Host terminals keep running.
  useEffect(
    () => () => {
      const ids = panes.current.map((pane) => pane.paneId);
      observeRemoteTerminalAgents({}, () => "");
      unbindRemoteTerminals(ids);
      closeTerminals(ids, undefined, "detach");
      panes.current = [];
      workspaceRef.current = undefined;
      snapshot.current = undefined;
      setWorkspace(undefined);
      setError("");
      setMessage("");
    },
    [key],
  );

  // While shown, a close nobody asked for reopens the tunnel with backoff.
  useEffect(() => {
    if (!tunnel || pinMismatch) return;
    tunnel.hold(true);
    return () => tunnel.close();
  }, [tunnel, pinMismatch]);

  const apply = useCallback(
    (state: Snapshot) => {
      if (!tunnel || !workspaceId) return;
      const next = remoteWorkspace(
        workspaceId,
        name.current,
        state.tabs,
        workspaceRef.current,
      );
      snapshot.current = state;
      const live = new Set(next.panes.map((pane) => pane.paneId));
      const gone = panes.current
        .map((pane) => pane.paneId)
        .filter((id) => !live.has(id));
      for (const pane of next.panes)
        bindRemoteTerminal({
          tunnel,
          workspaceId,
          paneId: pane.paneId,
          state: pane.state,
          session: pane.terminal
            ? {
                sessionId: pane.terminal.sessionId,
                sessionEpoch: pane.terminal.sessionEpoch,
              }
            : null,
        });
      unbindRemoteTerminals(gone);
      closeTerminals(gone, undefined, "detach");
      panes.current = next.panes;
      publish(next.workspace);
    },
    [tunnel, workspaceId, publish],
  );

  const read = useCallback(async () => {
    const rpc = rpcRef.current;
    const directory = tunnel
      ?.getView()
      .workspaces?.find((w) => w.id === workspaceId);
    if (!rpc || !directory) return undefined;
    const sequence = ++reads.current;
    const state = rpcParams(
      await rpc.call({
        method: "workspace.get",
        params: { context: workspaceContext(directory) },
      } as never),
      "workspace.get",
    ) as Snapshot;
    // Only the latest read is shown: answers can arrive out of order.
    if (sequence === reads.current && rpc === rpcRef.current) apply(state);
    return state;
  }, [tunnel, workspaceId, apply]);

  useEffect(() => {
    if (!tunnel || !workspaceId || pinMismatch) return;
    let cancelled = false;
    const rpc = new TunnelWorkspaceChannel(tunnel, workspaceId);
    rpcRef.current = rpc;
    setError("");
    (async () => {
      await tunnel.open();
      handledOpens.current = tunnel.getView().opens;
      const context = workspaceContext(
        await directoryWorkspace(tunnel, workspaceId),
      );
      const [state, capabilities] = await Promise.all([
        rpc.call({ method: "workspace.get", params: { context } } as never),
        rpc.call({
          method: "workspace.capabilities",
          params: { context },
        } as never),
      ]);
      if (cancelled) return;
      profiles.current = rpcParams(
        capabilities,
        "workspace.capabilities",
      ) as Profiles;
      reads.current++;
      apply(rpcParams(state, "workspace.get") as Snapshot);
    })().catch((e) => {
      if (!cancelled)
        setError(e instanceof Error ? e.message : "TUNNEL_FAILED");
    });
    return () => {
      cancelled = true;
      if (rpcRef.current === rpc) rpcRef.current = undefined;
      void rpc.close();
    };
  }, [tunnel, workspaceId, pinMismatch, attempt, apply]);

  // A reopened tunnel has new streams: read the workspace again (panes reattach by themselves).
  useEffect(() => {
    if (view.phase === "open" && view.opens > handledOpens.current) {
      handledOpens.current = view.opens;
      if (workspaceRef.current) setAttempt((value) => value + 1);
    }
  }, [view.phase, view.opens]);

  useEffect(
    () => tunnel?.onDirectoryChange(() => void read().catch(() => {})),
    [tunnel, read],
  );

  // The Host's view of the CLIs in its terminals: icons, dots and inbox entries as for local ones.
  useEffect(() => {
    const directory = view.workspaces?.find((w) => w.id === workspaceId);
    if (!directory) return;
    const terminals = new Map(directory.terminals.map((t) => [t.paneId, t]));
    observeRemoteTerminalAgents(
      Object.fromEntries(
        directory.terminals.map((t) => [t.paneId, t.agent ?? null]),
      ),
      (paneId) =>
        [view.hostName, directory.name, terminals.get(paneId)?.title]
          .filter(Boolean)
          .join(" · "),
    );
  }, [view.workspaces, view.hostName, workspaceId]);

  // Names travel end-to-end encrypted in the tunnel directory; the core keeps them for the sidebar list.
  useEffect(() => {
    if (!hostId || !view.workspaces) return;
    core.noteNames([
      {
        hostId,
        name: view.hostName,
        workspaces: view.workspaces.map((w) => ({
          workspaceId: w.id,
          name: w.name,
        })),
      },
    ]);
  }, [core, hostId, view.workspaces, view.hostName]);

  const selectPane = useCallback(
    (tabId: string, paneId?: string) => {
      const current = workspaceRef.current;
      const tab = current?.tabs.find((candidate) => candidate.id === tabId);
      if (
        !current ||
        !tab ||
        (current.activeTabId === tabId &&
          (!paneId || (tab.type === "terminal" && tab.activePaneId === paneId)))
      )
        return;
      publish({
        ...current,
        activeTabId: tabId,
        tabs: current.tabs.map((tab) =>
          tab.id === tabId && tab.type === "terminal" && paneId
            ? { ...tab, activePaneId: paneId }
            : tab,
        ),
      });
    },
    [publish],
  );

  const act = useCallback(
    async (action: TerminalAction, label: string) => {
      const rpc = rpcRef.current;
      const before = snapshot.current;
      if (mutating.current || !rpc || !before) return;
      mutating.current = true;
      setBusy(true);
      setMessage("");
      try {
        // The mutation names the revision the user saw: read it fresh first.
        const fresh = (await read().catch(() => undefined)) ?? before;
        const out = await runMutation(rpc, fresh, action);
        const after = await read().catch(() => undefined);
        if (out.outcome === "done") {
          const created =
            (action.kind === "create" || action.kind === "split") && after
              ? newPane(after.tabs, out.receipt)
              : undefined;
          if (created) selectPane(created.tabId, created.paneId);
        } else if (out.outcome === "failed")
          setMessage(
            t(
              "{action} did not complete ({code}). The workspace was refreshed; try again.",
              { action: label, code: out.code },
            ),
          );
        else
          setMessage(
            t(
              "{action} has an uncertain outcome. Check the tabs before trying again; it was not repeated.",
              { action: label },
            ),
          );
      } finally {
        mutating.current = false;
        setBusy(false);
      }
    },
    [read, selectPane],
  );

  const profileId = () => {
    const id = profiles.current?.profiles[0]?.profileId;
    if (!id)
      setMessage(t("The Host offers no shell profile for new terminals."));
    return id;
  };
  const pane = (paneId: string) =>
    panes.current.find((candidate) => candidate.paneId === paneId);

  const actions = {
    create() {
      const id = profileId();
      const tabs = workspaceRef.current?.tabs ?? [];
      if (id)
        void act(
          {
            kind: "create",
            tabName: nextTerminalTabName(
              tabs.map((tab) => ({ name: tab.customTitle ?? tab.title })),
            ),
            profileId: id,
          },
          t("New terminal"),
        );
    },
    split(paneId: string, axis: "horizontal" | "vertical") {
      const target = pane(paneId);
      const id = profileId();
      if (target && id)
        void act(
          { kind: "split", tabId: target.tabId, paneId, axis, profileId: id },
          t("New terminal"),
        );
    },
    rename(tabId: string, name: string) {
      void act({ kind: "rename", tabId, name }, t("Rename tab"));
    },
    async close(paneIds: string[]) {
      for (const paneId of paneIds) {
        const target = pane(paneId);
        if (target)
          await act(
            { kind: "close", paneId, expectedSession: target.terminal ?? null },
            t("Close terminal"),
          );
      }
    },
    restart(paneId: string) {
      const runtime = runningTerminal(paneId);
      // A failed stream attaches the same session again; only an ended one starts a new shell.
      if (runtime?.getSnapshot().status === "error") {
        runtime.reconnectRemote();
        return;
      }
      const target = pane(paneId);
      const id = profileId();
      if (target && id)
        void act(
          {
            kind: "restart",
            paneId,
            profileId: id,
            expectedSession: target.terminal ?? null,
          },
          t("Restart terminal"),
        );
    },
    move(paneId: string, targetPaneId: string, side: TabDropSide) {
      const source = pane(paneId);
      const target = pane(targetPaneId);
      if (!source || !target || paneId === targetPaneId) return;
      void act(
        {
          kind: "move",
          paneId,
          tabId: source.tabId,
          targetTabId: target.tabId,
          targetPaneId,
          placement: side === "left" || side === "top" ? "before" : "after",
          axis: side === "top" || side === "bottom" ? "vertical" : "horizontal",
        },
        t("Move active panel"),
      );
    },
    /** Moves every terminal of tab `tabId` into tab `targetTabId`, beside its active pane. */
    async merge(tabId: string, targetTabId: string, side: TabDropSide) {
      const moving = panes.current.filter((entry) => entry.tabId === tabId);
      const target = workspaceRef.current?.tabs.find(
        (tab) => tab.id === targetTabId,
      );
      let anchor =
        (target?.type === "terminal" && target.activePaneId) ||
        panes.current.find((entry) => entry.tabId === targetTabId)?.paneId;
      if (!anchor || tabId === targetTabId) return;
      const axis =
        side === "top" || side === "bottom" ? "vertical" : "horizontal";
      for (const [index, entry] of moving.entries()) {
        await act(
          {
            kind: "move",
            paneId: entry.paneId,
            tabId,
            targetTabId,
            targetPaneId: anchor,
            // Later panes follow the first one, keeping their order.
            placement:
              index === 0 && (side === "left" || side === "top")
                ? "before"
                : "after",
            axis,
          },
          t("Move active panel"),
        );
        anchor = entry.paneId;
      }
    },
    selectTab(tabId: string) {
      selectPane(tabId);
    },
    focusPane(paneId: string) {
      const target = pane(paneId);
      if (target) selectPane(target.tabId, paneId);
    },
    resize(splitId: string, ratio: number) {
      const current = workspaceRef.current;
      if (!current) return;
      const resize = (layout: Workspace["tabs"][number]): typeof layout => {
        if (layout.type !== "terminal") return layout;
        const visit = (node: typeof layout.layout): typeof node =>
          node.type !== "split"
            ? node
            : node.id === splitId
              ? { ...node, ratio }
              : {
                  ...node,
                  first: visit(node.first),
                  second: visit(node.second),
                };
        return { ...layout, layout: visit(layout.layout) };
      };
      publish({ ...current, tabs: current.tabs.map(resize) });
    },
    retry() {
      tunnel?.hold(true);
      setAttempt((value) => value + 1);
    },
    dismissMessage() {
      setMessage("");
    },
    acceptHostKey(fingerprint: string) {
      if (hostId) void core.acceptHostKey(hostId, fingerprint).catch(() => {});
    },
  };

  return {
    workspace,
    view,
    error,
    message,
    busy,
    actions,
    tunnel,
    // Panels share the shell's Host context; `attempt` rebuilds their streams after a reconnect.
    context: workspace ? snapshot.current?.context : undefined,
    capabilities: profiles.current?.capabilities,
    attempt,
  };
}
