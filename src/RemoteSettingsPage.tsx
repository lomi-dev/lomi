import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { canShareRemotely } from "./auth/model";
import { useAuthState } from "./auth/useAuthState";
import { errorMessage, native } from "./api";
import { t, useT } from "./i18n";
import { authorizeRetryDelay } from "./remote-authorize-retry";
import { authorizeRemoteAccess, getCoreClient } from "./remote-core-instance";
import {
  AREAS,
  KIND_LABELS,
  accessFromAreas,
  areaLevels,
  cleanDeviceName,
  errorCode,
  errorKey,
  pageState,
  presetAccess,
  type AreaId,
  type AreaLevel,
  type PartnerView,
} from "./remote-pairing-model";
import {
  onPairChanged,
  onPairCreated,
  remoteDeviceDefaultName,
  remoteDeviceRename,
  remotePairAccessSet,
  remotePairConfirm,
  remotePairState,
  remotePairUnpair,
  remotePairWatch,
  storeDeviceName,
  storedDeviceName,
  type PairAccess,
  type PairSnapshot,
} from "./remote-pairing";
import { ConnectDialog, RedeemDialog } from "./remote-pairing-dialogs";
import {
  SettingRow,
  SettingsNotice,
  SettingsPage,
  SettingsSection,
} from "./settings-ui";
import { Modal } from "./ui";

const errorText = (cause: unknown) => {
  const key = errorKey(cause);
  return key ? t(key) : errorMessage(cause);
};

function Sharing({
  partner,
  onSet,
  busy,
}: {
  partner: PartnerView;
  onSet: (access: PairAccess | null) => void;
  busy: boolean;
}) {
  const { outgoing, share } = partner;
  const presets = [
    ["view", t("View")],
    ["work", t("Work")],
    ["full", t("Full")],
  ] as const;
  const levels = outgoing ? areaLevels(outgoing) : null;
  return (
    <>
      <SettingRow
        label={t("Share with this device")}
        htmlFor="pair-share"
        description={
          share === "unavailable"
            ? t(
                "Sharing back needs a connection started from this computer with Connect a device.",
              )
            : undefined
        }
      >
        <input
          id="pair-share"
          className="settings-switch"
          type="checkbox"
          role="switch"
          checked={!!outgoing}
          disabled={share !== "ready" || busy}
          onChange={(event) =>
            onSet(event.target.checked ? presetAccess("work") : null)
          }
        />
      </SettingRow>
      {outgoing && share === "ready" && (
        <>
          <SettingRow label={t("Access")} stacked>
            <div className="pair-presets" role="group" aria-label={t("Access")}>
              {presets.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`button${outgoing.preset === id ? " button-primary" : ""}`}
                  aria-pressed={outgoing.preset === id}
                  disabled={busy}
                  onClick={() => onSet(presetAccess(id))}
                >
                  {label}
                </button>
              ))}
            </div>
          </SettingRow>
          <details className="settings-disclosure">
            <summary>{t("Customize")}</summary>
            {AREAS.map((area) => (
              <SettingRow
                key={area.id}
                label={t(area.label)}
                htmlFor={`pair-area-${area.id}`}
              >
                <select
                  id={`pair-area-${area.id}`}
                  value={levels?.[area.id]}
                  disabled={busy}
                  onChange={(event) =>
                    onSet(
                      accessFromAreas(
                        {
                          ...(levels as Record<AreaId, AreaLevel>),
                          [area.id]: event.target.value as AreaLevel,
                        },
                        outgoing ?? undefined,
                      ),
                    )
                  }
                >
                  {(["off", "view", "control"] as const)
                    .filter((l) => l !== "view" || area.view.length > 0)
                    .map((level) => (
                      <option key={level} value={level}>
                        {level === "off"
                          ? t("Off")
                          : level === "view"
                            ? t("View")
                            : t("Control")}
                      </option>
                    ))}
                </select>
              </SettingRow>
            ))}
          </details>
        </>
      )}
    </>
  );
}

export default function RemoteSettingsPage({
  available,
  disabledReason,
}: {
  available: boolean;
  disabledReason: string;
}) {
  useT();
  const core = getCoreClient();
  const coreState = useSyncExternalStore(core.subscribe, core.getState);
  const { state: authState } = useAuthState();
  const auth = canShareRemotely(authState)
    ? "signed-in"
    : authState?.status === "signed-out"
      ? "signed-out"
      : "checking";
  const usable = native && available && auth === "signed-in";
  const accountId = authState?.user?.id;
  const sessionId = authState?.session?.id;

  const [snapshot, setSnapshot] = useState<PairSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [shareDenied, setShareDenied] = useState(false);
  const [dialog, setDialog] = useState<
    "connect" | "redeem" | "disconnect" | null
  >(null);
  const [name, setName] = useState("");
  const [draft, setDraft] = useState("");
  const [nameError, setNameError] = useState("");

  const refresh = useCallback(async () => {
    try {
      setSnapshot(await remotePairState());
      setError("");
    } catch (cause) {
      // The core has no session yet; its next state change retries.
      if (errorCode(cause) !== "REMOTE_NOT_READY") setError(errorText(cause));
    }
  }, []);

  // Rust guards the account: another user or Remote account wipes the directory by itself.
  useEffect(() => {
    if (usable && sessionId) void core.connect();
  }, [core, usable, sessionId]);

  const authorizing = useRef(false);
  const authFailures = useRef(0);
  // Bumped to try again after a failure (the API may have been restarting) and on window focus.
  const [authTry, setAuthTry] = useState(0);
  const coreStatus = coreState.status;
  useEffect(() => {
    if (!usable || coreStatus !== "signed-out" || authorizing.current) return;
    authorizing.current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    authorizeRemoteAccess()
      .then(() => core.renew())
      .then(() => (authFailures.current = 0))
      .catch((cause) => {
        setError(errorText(cause));
        const delay = authorizeRetryDelay(++authFailures.current);
        if (delay !== undefined)
          timer = setTimeout(() => setAuthTry((n) => n + 1), delay);
      })
      .finally(() => (authorizing.current = false));
    return () => clearTimeout(timer);
  }, [core, usable, coreStatus, authTry]);
  useEffect(() => {
    const retry = () => {
      authFailures.current = 0;
      setAuthTry((n) => n + 1);
    };
    window.addEventListener("focus", retry);
    return () => window.removeEventListener("focus", retry);
  }, []);

  const corePair = (coreState as { pair?: { pairId: string; epoch: string } })
    .pair;
  const coreKey = `${coreStatus}|${corePair?.pairId}|${corePair?.epoch}`;
  useEffect(() => {
    if (usable) void refresh();
  }, [usable, coreKey, refresh]);

  useEffect(() => {
    if (!usable) return;
    let alive = true;
    const stops: (() => void)[] = [];
    const keep = (unlisten: () => void) =>
      alive ? stops.push(unlisten) : unlisten();
    void remotePairWatch().catch((cause) => setError(errorText(cause)));
    void onPairChanged(() => void refresh()).then(keep);
    void onPairCreated(() => void refresh()).then(keep);
    return () => {
      alive = false;
      for (const stop of stops) stop();
    };
  }, [usable, refresh]);

  useEffect(() => {
    if (!usable) return;
    let alive = true;
    const stored = storedDeviceName();
    if (stored) {
      setName(stored);
      setDraft(stored);
    } else
      void remoteDeviceDefaultName()
        .then((value) => {
          if (!alive) return;
          setName(value);
          setDraft(value);
        })
        .catch(() => {});
    return () => {
      alive = false;
    };
  }, [usable]);

  const saveName = async () => {
    const clean = cleanDeviceName(draft);
    if (!clean)
      return setNameError(t("Use 1–40 characters without control characters."));
    setBusy(true);
    try {
      await remoteDeviceRename(clean);
      storeDeviceName(clean);
      setName(clean);
      setDraft(clean);
      setNameError("");
      void refresh();
    } catch (cause) {
      setNameError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const setAccess = async (access: PairAccess | null) => {
    setBusy(true);
    try {
      const host = await remotePairAccessSet(access);
      setSnapshot((current) => current && { ...current, host });
      setError("");
    } catch (cause) {
      if (errorCode(cause) === "PAIR_NOT_TRUSTED") setShareDenied(true);
      else setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const confirmCodes = async (pairId: string) => {
    setBusy(true);
    try {
      await remotePairConfirm(pairId);
      await refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      await remotePairUnpair();
      setDialog(null);
      setShareDenied(false);
      await refresh();
    } catch (cause) {
      setDialog(null);
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const state = pageState({
    native,
    available,
    auth,
    snapshot,
    hosts: coreState.hosts,
    now: Date.now(),
    shareDenied,
  });
  const nameDirty = draft !== name;
  return (
    <SettingsPage title={t("Remote")}>
      {error && (
        <SettingsNotice tone="error" role="alert">
          {error}
        </SettingsNotice>
      )}
      {state.kind === "unavailable" && (
        <SettingsNotice>
          {state.reason === "desktop-only"
            ? t("Available in the desktop app.")
            : disabledReason}
        </SettingsNotice>
      )}
      {state.kind === "signed-out" && (
        <SettingsNotice>{t("Sign in to connect devices.")}</SettingsNotice>
      )}
      {coreStatus === "update-required" && (
        <SettingsNotice>
          {t("Update Lomi to use remote access.")}
        </SettingsNotice>
      )}
      {state.kind === "loading" &&
        !error &&
        coreStatus !== "update-required" && (
          <p className="settings-help" role="status">
            {t("Loading…")}
          </p>
        )}
      {state.kind === "none" && (
        <SettingsSection
          title={t("Connect a device")}
          description={t(
            "Link this computer with one phone, browser or other computer.",
          )}
        >
          <SettingRow label={t("Name of this device")} htmlFor="pair-name">
            <input
              id="pair-name"
              type="text"
              value={draft}
              maxLength={80}
              aria-invalid={!!nameError}
              onChange={(event) => {
                setDraft(event.target.value);
                setNameError("");
              }}
            />
            <button
              type="button"
              className="button"
              disabled={busy || !nameDirty}
              onClick={() => void saveName()}
            >
              {t("Save")}
            </button>
          </SettingRow>
          {nameError && (
            <SettingsNotice tone="error" role="alert">
              {nameError}
            </SettingsNotice>
          )}
          <SettingRow
            label={t("Pair")}
            description={t(
              "Connect a device shows a new code and cancels a code shown on another device. If the other device already shows a code, choose I have a code.",
            )}
          >
            <button
              type="button"
              className="button button-primary"
              disabled={!name}
              onClick={() => setDialog("connect")}
            >
              {t("Connect a device")}
            </button>
            <button
              type="button"
              className="button"
              disabled={!name}
              onClick={() => setDialog("redeem")}
            >
              {t("I have a code")}
            </button>
          </SettingRow>
        </SettingsSection>
      )}
      {state.kind === "paired" && (
        <>
          <SettingsSection title={t("Connected device")}>
            <SettingRow
              label={state.partner.name}
              description={t(KIND_LABELS[state.partner.kind])}
            >
              <span
                className="agent-control-badge"
                data-state={state.partner.online ? "ready" : undefined}
              >
                {state.partner.online ? t("Online") : t("Offline")}
              </span>
            </SettingRow>
            <SettingRow
              label={t("Security code")}
              description={t(
                "Check that this code is the same on both devices.",
              )}
            >
              <code className="pair-check">{state.partner.check}</code>
            </SettingRow>
            {state.partner.awaitingConfirm ? (
              <SettingRow label={t("Confirm connection")}>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void disconnect()}
                >
                  {t("Codes differ")}
                </button>
                <button
                  type="button"
                  className="button button-primary"
                  disabled={busy}
                  onClick={() => void confirmCodes(state.partner.pairId)}
                >
                  {t("Codes match")}
                </button>
              </SettingRow>
            ) : (
              <>
                {state.partner.waiting && (
                  <SettingRow
                    label={t("Waiting for confirmation on {name}", {
                      name: state.partner.name,
                    })}
                  />
                )}
                <Sharing
                  partner={state.partner}
                  onSet={(a) => void setAccess(a)}
                  busy={busy}
                />
              </>
            )}
            <SettingRow label={t("Disconnect")}>
              <button
                type="button"
                className="button"
                onClick={() => setDialog("disconnect")}
              >
                {t("Disconnect")}
              </button>
            </SettingRow>
          </SettingsSection>
        </>
      )}
      {state.kind === "other" && (
        <SettingsNotice
          action={
            <button
              type="button"
              className="button"
              onClick={() =>
                void openUrl("https://auth.lomi.dev").catch((cause) =>
                  setError(errorMessage(cause)),
                )
              }
            >
              {t("Open auth.lomi.dev")}
            </button>
          }
        >
          {t(
            "Your account already has a connection: {a} ↔ {b}. Disconnect it on auth.lomi.dev to connect other devices.",
            { a: state.names[0], b: state.names[1] },
          )}
        </SettingsNotice>
      )}
      {dialog === "connect" && (
        <ConnectDialog
          name={name}
          onClose={() => {
            setDialog(null);
            void refresh();
          }}
        />
      )}
      {dialog === "redeem" && (
        <RedeemDialog
          name={name}
          accountId={accountId}
          onClose={() => {
            setDialog(null);
            void refresh();
          }}
        />
      )}
      {dialog === "disconnect" && (
        <Modal
          title={t("Disconnect")}
          className="remote-sharing-dialog device-approval-dialog"
          onClose={() => setDialog(null)}
        >
          <div className="dialog-form dialog-layout" aria-busy={busy}>
            <div className="dialog-content">
              <p>
                {t(
                  "Disconnect this computer from {name}? Both devices lose access to each other.",
                  { name: state.kind === "paired" ? state.partner.name : "" },
                )}
              </p>
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="button"
                onClick={() => setDialog(null)}
              >
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="button button-primary"
                disabled={busy}
                onClick={() => void disconnect()}
              >
                {t("Disconnect")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </SettingsPage>
  );
}
