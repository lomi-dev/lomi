import { useEffect, useState, useSyncExternalStore } from "react";
import { Folder, Globe } from "./icons";
import { api } from "./api";
import { githubOwner } from "./workspace-logo";
import type { WorkspaceAppearance } from "./workspace-appearance";
import { getCoreClient } from "./remote-core-instance";
import {
  remoteLogoHash,
  remoteLogoImage,
  remoteLogoUrl,
  type RemoteLogo,
} from "./remote-logo";
import { tunnelFor, workspaceContext } from "../../remote-web/src/core/tunnel";
import { rpcParams } from "../../remote-web/src/core/workbench-actions";

// Resolved once per key for the app lifetime; project favicons refresh on restart.
const autoLogos = new Map<string, Promise<string | null>>();
const pickedLogos = new Map<string, Promise<string | null>>();

function cached(
  cache: Map<string, Promise<string | null>>,
  key: string,
  load: () => Promise<string | null>,
) {
  let value = cache.get(key);
  if (!value) {
    value = load().catch(() => null);
    cache.set(key, value);
  }
  return value;
}

async function loadAuto(project: string) {
  const favicon = await api<string | null>("workspace_favicon", { project });
  if (favicon) return favicon;
  const origin = await api<string | null>("workspace_origin_url", {
    project,
  });
  const owner = origin && githubOwner(origin);
  return owner ? `https://github.com/${owner}.png?size=64` : null;
}

function useLogo(
  cache: Map<string, Promise<string | null>>,
  key: string | undefined,
  load: (key: string) => Promise<string | null>,
) {
  const [resolved, setResolved] = useState<{
    key: string;
    src: string | null;
  }>();
  useEffect(() => {
    if (!key) return;
    let current = true;
    void cached(cache, key, () => load(key)).then(
      (src) => current && setResolved({ key, src }),
    );
    return () => {
      current = false;
    };
  }, [cache, key, load]);
  return key && resolved?.key === key ? resolved.src : null;
}

const loadPicked = (id: string) =>
  api<string | null>("workspace_logo_read", { id });

export default function WorkspaceAvatar({
  appearance,
  project,
  className = "",
  shared = false,
}: {
  appearance?: WorkspaceAppearance;
  /** Project folder used to find an automatic logo. */
  project?: string;
  className?: string;
  /** Shared from this app: without a logo the globe replaces the folder, as for remote rows. */
  shared?: boolean;
}) {
  const picked = useLogo(pickedLogos, appearance?.logo, loadPicked);
  const explicit = !!(appearance?.logo || appearance?.image);
  const auto = useLogo(autoLogos, explicit ? undefined : project, loadAuto);
  const src = picked ?? appearance?.image ?? auto;
  const [failed, setFailed] = useState<string>();
  const image = !!src && src !== failed;
  return (
    <span
      className={`workspace-avatar ${className}`}
      aria-hidden="true"
      data-shared-globe={shared && !image ? "" : undefined}
    >
      {image ? (
        <img src={src} alt="" onError={() => setFailed(src)} />
      ) : shared ? (
        <>
          <Globe size={19} />
          <span className="workspace-shared-dot" />
        </>
      ) : (
        <Folder size={19} />
      )}
    </span>
  );
}

/** A remote workspace's logo (GitHub avatar, or the Host's image fetched while its tunnel is open); the globe without one or when it fails to load. */
export function RemoteWorkspaceAvatar({
  hostId,
  workspaceId,
  logo,
}: {
  hostId: string;
  workspaceId: string;
  logo?: RemoteLogo | null;
}) {
  const tunnel = tunnelFor(
    getCoreClient() as unknown as Parameters<typeof tunnelFor>[0],
    hostId,
  );
  const view = useSyncExternalStore(tunnel.subscribe, tunnel.getView);
  const directory = view.workspaces?.find((w) => w.id === workspaceId);
  const open = view.phase === "open" && !!directory;
  const hash = remoteLogoHash(logo);
  const [fetched, setFetched] = useState<{ hash: string; src: string }>();
  // The image comes only through the tunnel, which the sidebar does not open by itself.
  // Only from idle: a failed open stays closed instead of retrying on every render.
  useEffect(() => {
    if (hash && view.phase === "idle") void tunnel.open().catch(() => {});
  }, [hash, view.phase, tunnel]);
  useEffect(() => {
    if (!hash || !open || !directory) return;
    let current = true;
    void remoteLogoImage(hash, async () =>
      rpcParams(
        await tunnel.rpc(
          {
            method: "workspace.logo",
            params: { context: workspaceContext(directory) },
          } as never,
          { workspaceId },
        ),
        "workspace.logo",
      ),
    ).then(
      (src) => current && setFetched({ hash, src }),
      () => {},
    );
    return () => {
      current = false;
    };
    // `directory` changes with every directory update; the hash is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hash, open, tunnel, workspaceId]);
  const src =
    remoteLogoUrl(logo) ?? (fetched?.hash === hash ? fetched?.src : undefined);
  const [failed, setFailed] = useState<string>();
  return (
    <span className="workspace-avatar" aria-hidden="true">
      {src && src !== failed ? (
        <img src={src} alt="" onError={() => setFailed(src)} />
      ) : (
        <Globe size={19} />
      )}
    </span>
  );
}
