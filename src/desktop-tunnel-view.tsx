import {
  lazy,
  Suspense,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { useT } from "./i18n";
import { openRemoteView } from "./remote-core-instance";
import { SessionsHome } from "../../remote-web/src/core/SessionsHome";
import { listHosts } from "../../remote-web/src/core/list";
import type { SnapshotHost } from "../../remote-web/src/core/host";
import type { CoreClient } from "../../remote-web/src/core/client";
import {
  hostLabel,
  workspaceLabel,
  type NativeCoreClient,
} from "./remote-core-native";
// A workspace window loads no Workbench, so the Tailwind theme must come with this view.
import "../../remote-web/src/remote-v2-embed.css";
import "./remote-tunnel-embed.css";

const TunnelWorkspace = lazy(() =>
  import("../../remote-web/src/core/TunnelWorkspace").then((m) => ({
    default: m.TunnelWorkspace,
  })),
);

/** The path of the Host's tunnel (core race winner): direct on the LAN or via the relay. */
function useTunnelPath(client: NativeCoreClient, hostId: string | undefined) {
  const [won, setWon] = useState<{ tunnel: number; path: string }>();
  useEffect(
    () =>
      client.onTunnelEvent((tunnel, event) => {
        if (event.type === "raceState" && event.host === hostId) {
          if (event.state === "won")
            setWon({ tunnel, path: String(event.path) });
        } else if (event.type === "tunnelState" && event.state === "closed") {
          setWon((w) => (w?.tunnel === tunnel ? undefined : w));
        }
      }),
    [client, hostId],
  );
  return won?.path;
}

/**
 * Remote Web's tunnel workspace (P3b) on the native core: pick a shared workspace from the
 * Host list and use its terminal, files and Git over the one device tunnel.
 */
export function DesktopTunnelView({
  client,
  target,
}: {
  client: NativeCoreClient;
  /** A workspace window shows this one workspace without the list. */
  target?: { hostId: string; workspaceId: string; threadId?: string };
}) {
  const { t } = useT();
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const [picked, setSelected] = useState<{
    hostId: string;
    workspaceId: string;
    threadId?: string;
  }>();
  const selected = target ?? picked;
  const [windowError, setWindowError] = useState<string>();
  const hosts = state.hosts.filter((h) => h.workspaces.length > 0);
  const host = hosts.find((h) => h.id === selected?.hostId);
  const path = useTunnelPath(client, selected?.hostId);
  return (
    <div className="flex h-full min-h-0">
      {!target && (
        <nav
          aria-label="Shared workspaces"
          className="flex w-60 shrink-0 flex-col gap-1 overflow-auto p-2"
        >
          {!hosts.length && <p>No shared workspaces yet.</p>}
          {hosts.flatMap((h) =>
            h.workspaces.map((w) => (
              <button
                key={h.id + w.id}
                type="button"
                className="button flex w-full min-w-0 flex-col items-start gap-0.5 text-left"
                title={workspaceLabel(w) + " · " + hostLabel(h)}
                disabled={!h.online}
                aria-current={
                  selected?.hostId === h.id && selected.workspaceId === w.id
                    ? "true"
                    : undefined
                }
                onClick={() => setSelected({ hostId: h.id, workspaceId: w.id })}
              >
                <span className="block w-full truncate">
                  {workspaceLabel(w)}
                </span>
                <span className="block w-full truncate text-[11px] opacity-70">
                  {hostLabel(h)}
                </span>
              </button>
            )),
          )}
        </nav>
      )}
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {selected && !host ? (
          <p className="p-4">Waiting for the host…</p>
        ) : selected ? (
          <>
            <div className="flex items-center justify-end gap-2 px-2 py-1">
              {path && (
                <span className="text-[11px] opacity-70" data-path={path}>
                  {path === "direct" ? t("Direct") : t("Via relay")}
                </span>
              )}
              {!target && windowError !== undefined && (
                <span role="alert" className="text-[12px]">
                  {windowError}
                </span>
              )}
              {!target && (
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    setWindowError(undefined);
                    openRemoteView(
                      selected.hostId,
                      selected.workspaceId,
                      selected.threadId,
                    ).then(
                      // The window takes the workspace over: this view's tunnel would keep
                      // the terminal's control lease and the window's claim would be refused.
                      () => setSelected(undefined),
                      (e) => {
                        console.error("Open in window failed", e);
                        setWindowError(
                          typeof e === "string" && e
                            ? e
                            : "The remote workspace window could not be opened.",
                        );
                      },
                    );
                  }}
                >
                  Open in window
                </button>
              )}
            </div>
            <Suspense fallback={null}>
              <TunnelWorkspace
                key={selected.hostId + selected.workspaceId}
                // The web client type is a class; the tunnel only uses its port members.
                client={client as unknown as CoreClient}
                hostId={selected.hostId}
                workspaceId={selected.workspaceId}
                pinMismatch={host?.pinMismatch === true}
                pin={host}
                openThreadId={selected.threadId}
              />
            </Suspense>
          </>
        ) : (
          <>
            <SessionsHome
              hosts={listHosts(state.hosts as SnapshotHost[], state.fresh)}
              onOpen={setSelected}
            />
            <p className="p-4 text-[11px] opacity-70">
              Chats here live on the Host. The AI chat of this app keeps its
              own, separate history.
            </p>
          </>
        )}
      </main>
    </div>
  );
}
