import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CodeDisplay, CodeInput } from "./CodeInput";
import {
  deviceErrorText,
  hostDevices,
  validApprovalCode,
  type DeviceApproval,
} from "./host-devices";
import { t, useT } from "./i18n";
import { dismissToast, showToast } from "./toasts";
import { Modal } from "./ui";

/** The device the approval dialog is open for; `{}` approves any device by its code. */
type Request = { deviceName?: string; reason?: DeviceApproval["reason"] };
let request: Request | undefined;
const requestListeners = new Set<() => void>();
const setRequest = (next: Request | undefined) => {
  request = next;
  for (const listener of requestListeners) listener();
};
/** Opens the code dialog; Settings and the device toast share it. */
export const openDeviceApproval = (next: Request = {}) => setRequest(next);

/**
 * Host side: the owner types the 6 digits the device shows. The Host never displays the code,
 * so a device cannot be approved without someone looking at it.
 */
export function ApproveDeviceDialog({
  deviceName,
  reason,
  onClose,
}: Request & { onClose: () => void }) {
  useT();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const approve = async (value = code) => {
    if (busy || !validApprovalCode(value)) return;
    setBusy(true);
    try {
      await hostDevices.approve(value);
      showToast({
        id: "device-approved",
        kind: "finished",
        title: deviceName
          ? t("{name} is connected", { name: deviceName })
          : t("Device approved"),
      });
      onClose();
    } catch (cause) {
      setError(deviceErrorText(cause));
      setCode("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={reason === "control" ? t("Allow control") : t("Approve device")}
      className="remote-sharing-dialog device-approval-dialog"
      onClose={onClose}
    >
      <div className="dialog-form dialog-layout" aria-busy={busy}>
        <div className="dialog-content">
          <p>
            {deviceName
              ? t("Enter the code shown on {name}.", { name: deviceName })
              : t("Enter the code shown on the device.")}
          </p>
          <CodeInput
            label={t("Code shown on the device")}
            value={code}
            disabled={busy}
            invalid={!!error}
            autoFocus
            onChange={(value) => {
              setCode(value);
              if (value) setError("");
            }}
            onComplete={(value) => void approve(value)}
          />
          {error && <p role="alert">{error}</p>}
        </div>
        <div className="dialog-actions">
          <button type="button" className="button" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button
            type="button"
            className="button button-primary"
            disabled={busy || !validApprovalCode(code)}
            onClick={() => void approve()}
          >
            {t("Approve")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

const POLL_MS = 3000;
const shown = new Set<string>();
const toastId = (circuit: string) => `device-request-${circuit}`;

/**
 * Host side: a device waiting for approval pops up as a toast with Deny and Approve; Approve
 * opens the code dialog. Polls the local Host (it answers only while something is shared).
 */
export function DeviceApprovalCenter() {
  useT();
  const current = useSyncExternalStore(
    (listener) => {
      requestListeners.add(listener);
      return () => {
        requestListeners.delete(listener);
      };
    },
    () => request,
  );
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      let pending: DeviceApproval[];
      try {
        pending = (await hostDevices.list()).pending;
      } catch {
        return; // nothing shared, or the Host is starting
      }
      if (!active) return;
      const waiting = new Set(pending.map((item) => item.circuit));
      for (const circuit of shown)
        if (!waiting.has(circuit)) {
          shown.delete(circuit);
          dismissToast(toastId(circuit));
        }
      // While the code dialog is open the request is being answered; a toast would repeat it.
      if (request) return;
      for (const item of pending) {
        if (shown.has(item.circuit)) continue;
        shown.add(item.circuit);
        showToast({
          id: toastId(item.circuit),
          kind: "attention",
          // Any way the toast goes (an action, the dialog cancelled, a failed deny) lets the next
          // poll show it again while the device still waits.
          onClose: () => shown.delete(item.circuit),
          title:
            item.reason === "control"
              ? t("{name} asks for control", { name: item.deviceName })
              : t("{name} wants to connect", { name: item.deviceName }),
          dismissible: false,
          actions: [
            {
              label: t("Deny"),
              run: () => hostDevices.deny(item.circuit).catch(() => {}),
            },
            {
              label: t("Approve"),
              primary: true,
              run: () =>
                openDeviceApproval({
                  deviceName: item.deviceName,
                  reason: item.reason,
                }),
            },
          ],
        });
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  return current ? (
    <ApproveDeviceDialog {...current} onClose={() => setRequest(undefined)} />
  ) : null;
}

/**
 * Device side: until the Host approves this device, its workspace stays dimmed behind a card;
 * Authenticate opens the code to type on the Host. Closing the dialog keeps the card.
 */
export function RemoteApprovalOverlay({
  code,
  control,
  hostName,
}: {
  code: string;
  control?: boolean;
  hostName?: string;
}) {
  useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="remote-approval-overlay">
      <div className="remote-approval-card" role="alert">
        <h2>{control ? t("Allow control") : t("Confirm this device")}</h2>
        <p>
          {hostName
            ? t("Approve it on {host}.", { host: hostName })
            : t("Approve it on the computer that shares this workspace.")}
        </p>
        <button
          type="button"
          className="button button-primary"
          onClick={() => setOpen(true)}
        >
          {t("Authenticate")}
        </button>
      </div>
      {open && (
        <Modal
          title={t("Pairing code")}
          className="remote-sharing-dialog device-approval-dialog"
          onClose={() => setOpen(false)}
        >
          <div className="dialog-form dialog-layout">
            <div className="dialog-content">
              <p>
                {t(
                  "Enter it in Lomi on that computer, or on a server run lomiremote devices approve.",
                )}
              </p>
              <CodeDisplay code={code} label={t("Pairing code")} />
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="button"
                onClick={() => setOpen(false)}
              >
                {t("Close")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Device side: one-off remote messages appear as toasts instead of banners over the stage. */
export function RemoteMessageToasts({
  message,
  limited,
  onDismiss,
}: {
  message?: string;
  limited?: boolean;
  onDismiss: () => void;
}) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    if (!message) return;
    showToast({
      id: "remote-message",
      title: message,
      timeout: 0,
      onClose: () => dismiss.current(),
    });
  }, [message]);
  useEffect(() => {
    if (limited)
      showToast({
        id: "remote-limited",
        kind: "attention",
        title: t("Too many approval requests to this Host. Try again later."),
      });
  }, [limited]);
  return null;
}
