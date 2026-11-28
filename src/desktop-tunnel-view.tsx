import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import type { CoreClient } from "../../remote-web/src/core/client";
import type { NativeCoreClient } from "./remote-core-native";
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
    <div style={{ display: "flex", height: "100%", minHeight: 0 }}>
      <nav
        aria-label="Shared workspaces"
        style={{ width: 220, flex: "none", overflow: "auto", padding: 8 }}
      >
        {!hosts.length && <p>No shared workspaces yet.</p>}
        {hosts.flatMap((h) =>
          h.workspaces.map((w) => (
            <button
              key={h.id + w.id}
              type="button"
              className="button"
              style={{ display: "block", width: "100%", marginBottom: 4 }}
              disabled={!h.online}
              aria-current={
                selected?.hostId === h.id && selected.workspaceId === w.id
                  ? "true"
                  : undefined
              }
              onClick={() => setSelected({ hostId: h.id, workspaceId: w.id })}
            >
              {(h.name ?? "Computer " + h.id.slice(0, 8)) +
                " · " +
                (w.name ?? "Workspace " + w.id.slice(0, 8))}
            </button>
          )),
        )}
      </nav>
      <main style={{ flex: 1, minWidth: 0, position: "relative" }}>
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
          <p style={{ padding: 16 }}>Choose a shared workspace.</p>
        )}
      </main>
    </div>
  );
}
