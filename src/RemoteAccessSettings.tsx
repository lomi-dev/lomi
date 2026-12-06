import {
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { canShareRemotely } from "./auth/model";
import { useAuthState } from "./auth/useAuthState";
import {
  remoteAccountLookupIsCurrent,
  remoteAuthSessionKey,
} from "./desktop-remote-account";
import { native } from "./api";
import { t, useT } from "./i18n";
import { authorizeRemoteAccess, getCoreClient } from "./remote-core-instance";
import { SettingRow, SettingsSection } from "./settings-ui";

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

  let description = "";
  let control: ReactNode = null;
  let tone: "info" | "error" = "info";
  if (!native) description = t("Available in the desktop app.");
  else if (!available)
    description = t(
      "The identity, Remote API, and relay services are not configured in this build.",
    );
  else if (!authState || authState.status === "checking")
    description = t("Checking the signed-in Lomi account…");
  else if (authState.status === "signed-out")
    description = t("Sign in to use remote workspaces.");
  else if (!canShareRemotely(authState)) {
    tone = authState.status === "error" ? "error" : "info";
    description =
      authState.status === "offline"
        ? t(
            "An online Lomi account session is required to view shared workspaces.",
          )
        : authState.status === "error" ||
            authState.status === "storage-locked" ||
            authState.status === "unavailable"
          ? (authState.message ?? t("The Lomi account session is unavailable."))
          : t("Checking the signed-in Lomi account…");
  } else if (status === "signed-out") {
    // The session exchange answers 401 until this device is authorized (or after a revoke).
    if (authorizationError) {
      tone = "error";
      description = t("Workspace access could not be enabled. Try again.");
    }
    control = (
      <button
        type="button"
        className="button button-primary"
        disabled={authorizationBusy}
        onClick={() => void enableWorkspaceAccess()}
      >
        {authorizationBusy ? t("Enabling…") : t("Enable")}
      </button>
    );
  } else if (status === "update-required") {
    tone = "error";
    description = t("Update Lomi to view shared workspaces.");
  } else
    control = (
      <span className="agent-control-badge" data-state="ready">
        {t("On")}
      </span>
    );
  return (
    <SettingsSection title={t("Remote workspaces")}>
      <SettingRow
        label={t("Open workspaces from your other devices")}
        description={
          description && (
            <span
              data-tone={tone}
              role={tone === "error" ? "alert" : undefined}
            >
              {description}
            </span>
          )
        }
      >
        {control}
      </SettingRow>
    </SettingsSection>
  );
}
