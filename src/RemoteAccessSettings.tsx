import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { canShareRemotely } from "./auth/model";
import { useAuthState } from "./auth/useAuthState";
import {
  remoteAccountLookupIsCurrent,
  remoteAuthSessionKey,
} from "./desktop-remote-account";
import { native } from "./api";
import { t, useT } from "./i18n";
import { authorizeRemoteAccess, getCoreClient } from "./remote-core-instance";
import { SettingsNotice } from "./settings-ui";

/** Keeps the native core connected and lets the user authorize this device for shared workspaces. */
export function RemoteAccessSettings({ available }: { available: boolean }) {
  useT();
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
        {t("Remote workspace viewing is available in the desktop app.")}
      </SettingsNotice>
    );
  }
  if (!available) {
    return (
      <SettingsNotice>
        {t(
          "The identity, Remote API, and relay services are not configured in this build.",
        )}
      </SettingsNotice>
    );
  }
  if (!authState) {
    return (
      <SettingsNotice>
        {t("Checking the signed-in Lomi account…")}
      </SettingsNotice>
    );
  }
  if (authState.status === "signed-out") {
    return (
      <SettingsNotice>
        {t(
          "Sign in to your Lomi account on this device to view workspaces shared by another Lomi host.",
        )}
      </SettingsNotice>
    );
  }
  if (!canShareRemotely(authState)) {
    const message =
      authState.status === "offline"
        ? t(
            "An online Lomi account session is required to view shared workspaces.",
          )
        : authState.status === "error" ||
            authState.status === "storage-locked" ||
            authState.status === "unavailable"
          ? (authState.message ?? t("The Lomi account session is unavailable."))
          : t("Checking the signed-in Lomi account…");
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
            {authorizationBusy ? t("Enabling…") : t("Enable workspace access")}
          </button>
        }
      >
        {authorizationError
          ? t("Workspace access could not be enabled. Try again.")
          : t(
              "Enable this device to view workspaces shared by another Lomi host.",
            )}
      </SettingsNotice>
    );
  }
  if (status === "update-required") {
    return (
      <SettingsNotice tone="error" role="alert">
        {t("Update Lomi to view shared workspaces.")}
      </SettingsNotice>
    );
  }
  return (
    <SettingsNotice>
      {t(
        "Workspace access is enabled on this device. Shared workspaces appear in the Workspaces sidebar.",
      )}
    </SettingsNotice>
  );
}
