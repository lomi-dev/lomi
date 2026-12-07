import { useEffect, useRef, useState } from "react";
import { CodeDisplay } from "./CodeInput";
import { t, useT } from "./i18n";
import { showToast } from "./toasts";
import { Modal } from "./ui";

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
