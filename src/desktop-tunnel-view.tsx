import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import type { CoreClient } from "../../remote-web/src/core/client";
import {
  hostLabel,
  workspaceLabel,
  type NativeCoreClient,
} from "./remote-core-native";
import "./remote-tunnel-embed.css";

const TunnelWorkspace = lazy(() =>
  import("../../remote-web/src/core/TunnelWorkspace").then((m) => ({
    default: m.TunnelWorkspace,
  })),
);

/**
 * Remote Web's tunnel workspace (P3b) on the native core: pick a shared workspace from the
 * Host list and use its terminal, files and Git over the one device tunnel.
 */
export function DesktopTunnelView({ client }: { client: NativeCoreClient }) {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const [selected, setSelected] = useState<{
    hostId: string;
    workspaceId: string;
  }>();
  const hosts = state.hosts.filter((h) => h.workspaces.length > 0);
  const host = hosts.find((h) => h.id === selected?.hostId);
  return (
    <div className="flex h-full min-h-0">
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
              <span className="block w-full truncate">{workspaceLabel(w)}</span>
              <span className="block w-full truncate text-[11px] opacity-70">
                {hostLabel(h)}
              </span>
            </button>
          )),
        )}
      </nav>
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {selected ? (
          <Suspense fallback={null}>
            <TunnelWorkspace
              key={selected.hostId + selected.workspaceId}
              // The web client type is a class; the tunnel only uses its port members.
              client={client as unknown as CoreClient}
              hostId={selected.hostId}
              workspaceId={selected.workspaceId}
              pinMismatch={host?.pinMismatch === true}
            />
          </Suspense>
        ) : (
          <p className="p-4">Choose a shared workspace.</p>
        )}
      </main>
    </div>
  );
}
