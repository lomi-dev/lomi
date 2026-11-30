import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { RemoteViewReference } from "../../remote-web/src/remote-view-reference";
import { canShareRemotely } from "./auth/model";
import { useAuthState } from "./auth/useAuthState";
import {
  remoteAccountLookupIsCurrent,
  remoteAuthSessionKey,
} from "./desktop-remote-account";
import { native } from "./api";
import { authorizeRemoteAccess, getCoreClient } from "./remote-core-instance";
import { SettingsNotice } from "./settings-ui";
import { DesktopTunnelView } from "./desktop-tunnel-view";

type DesktopRemoteProps = { available: boolean } & (
  | { entry: "selector"; initialTarget?: never }
  | {
      /** A workspace window (`workspace`) fills the viewport; `stage` fills its container. */
      entry: "workspace" | "stage";
      initialTarget: (RemoteViewReference & { threadId?: string }) | undefined;
    }
);

/** Remote on the desktop: the native core lists the Hosts, each workspace runs over a device tunnel. */
export function DesktopRemote({
  available,
  entry,
  initialTarget,
}: DesktopRemoteProps) {
  const core = getCoreClient();
  const status = useSyncExternalStore(core.subscribe, core.getState).status;
  const [authorizationBusy, setAuthorizationBusy] = useState(false);
  const [authorizationError, setAuthorizationError] = useState(false);
  const { state: authState, current: currentAuthState } = useAuthState();
  const authSessionKey = remoteAuthSessionKey(authState);
  const usable =
    native && available && !!authState && canShareRemotely(authState);

  // Rust guards the account: another user or Remote account wipes the directory by itself.
  useEffect(() => {
    if (usable && authSessionKey) void core.connect();
  }, [core, usable, authSessionKey]);

  const enableWorkspaceAccess = useCallback(async () => {
    if (!authState || !authSessionKey) return;
    const revision = authState.revision;
    setAuthorizationBusy(true);
    setAuthorizationError(false);
    try {
      await authorizeRemoteAccess();
      if (
        remoteAccountLookupIsCurrent(
          revision,
          authSessionKey,
          currentAuthState.current,
        )
      )
        await core.renew();
    } catch {
      setAuthorizationError(true);
    } finally {
      setAuthorizationBusy(false);
    }
  }, [authState, authSessionKey, currentAuthState, core]);

  if (!native) {
    return (
      <SettingsNotice>
        Remote workspace viewing is available in the desktop app.
      </SettingsNotice>
    );
  }
  if (!available) {
    return (
      <SettingsNotice>
        The identity, Remote API, and relay services are not configured in this
        build.
      </SettingsNotice>
    );
  }
  if (entry !== "selector" && !initialTarget) {
    return (
      <SettingsNotice>
        This remote workspace reference is invalid. Open a workspace again from
        its current view.
      </SettingsNotice>
    );
  }
  if (!authState) {
    return (
      <SettingsNotice>Checking the signed-in Lomi account…</SettingsNotice>
    );
  }
  if (authState.status === "signed-out") {
    return (
      <SettingsNotice>
        Sign in to your Lomi account on this device to view workspaces shared by
        another Lomi host.
      </SettingsNotice>
    );
  }
  if (!canShareRemotely(authState)) {
    const message =
      authState.status === "offline"
        ? "An online Lomi account session is required to view shared workspaces."
        : authState.status === "error" ||
            authState.status === "storage-locked" ||
            authState.status === "unavailable"
          ? (authState.message ?? "The Lomi account session is unavailable.")
          : "Checking the signed-in Lomi account…";
    return (
      <SettingsNotice tone={authState.status === "error" ? "error" : "info"}>
        {message}
      </SettingsNotice>
    );
  }
  // The session exchange answers 401 until this device is authorized (or after a revoke).
  if (status === "signed-out") {
    return (
      <SettingsNotice
        tone={authorizationError ? "error" : "info"}
        role={authorizationError ? "alert" : "note"}
        action={
          <button
            type="button"
            className="button button-primary"
            disabled={authorizationBusy}
            onClick={() => void enableWorkspaceAccess()}
          >
            {authorizationBusy ? "Enabling…" : "Enable workspace access"}
          </button>
        }
      >
        {authorizationError
          ? "Workspace access could not be enabled. Try again."
          : "Enable this device to view workspaces shared by another Lomi host."}
      </SettingsNotice>
    );
  }
  if (status === "update-required") {
    return (
      <SettingsNotice tone="error" role="alert">
        Update Lomi to view shared workspaces.
      </SettingsNotice>
    );
  }

  return (
    <div
      className="desktop-remote"
      style={{
        height:
          entry === "workspace"
            ? "100dvh"
            : entry === "stage"
              ? "100%"
              : "75dvh",
      }}
    >
      <DesktopTunnelView client={core} target={initialTarget} />
    </div>
  );
}
