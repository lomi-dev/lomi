import { useEffect, useRef } from "react";
import { getCoreClient } from "./remote-core-instance";
import { unnamedHostIds } from "./remote-workspace-rows";
import { tunnelFor } from "../../remote-web/src/core/tunnel";

/**
 * Names are end-to-end encrypted: the server has none, so the Hosts' names reach the sidebar only
 * through a tunnel. Open one per unnamed Host and hand its directory to the core, which keeps it.
 */
export function useRemoteNames(
  hosts: Parameters<typeof unnamedHostIds>[0],
  enabled: boolean,
) {
  const core = getCoreClient();
  const tried = useRef(new Set<string>());
  const key = enabled ? unnamedHostIds(hosts).join(",") : "";
  useEffect(() => {
    const wanted = new Set(key ? key.split(",") : []);
    for (const id of tried.current)
      if (!wanted.has(id)) tried.current.delete(id);
    for (const hostId of wanted) {
      if (tried.current.has(hostId)) continue;
      tried.current.add(hostId);
      const tunnel = tunnelFor(
        core as unknown as Parameters<typeof tunnelFor>[0],
        hostId,
      );
      const learn = () => {
        const view = tunnel.getView();
        if (view.workspaces)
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
        if (view.workspaces || view.phase === "closed") off();
      };
      // The tunnel stays open for the workspace the user opens next; closing it here could cut that one.
      const off = tunnel.subscribe(learn);
      void tunnel.open().then(learn, off);
    }
  }, [core, key]);
}
