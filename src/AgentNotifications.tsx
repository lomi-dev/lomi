import { useEffect, useId, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  isPermissionGranted,
  requestPermission,
} from "@tauri-apps/plugin-notification";
import { api, errorMessage, native } from "./api";
import { useT } from "./i18n";
import {
  notificationContext,
  subscribeAgentNotifications,
} from "./agent-notifications";
import type { Session } from "./model";
import { runningTerminal } from "./terminal-runtime";
import { Modal } from "./ui";
import { reportNotificationError } from "./notifications";

interface NotificationSetup {
  path: string;
  revision: string | null;
  configured: boolean;
}

export function useAgentNotifications(
  session: Session | undefined,
  onError: (message: string) => void,
  onConfigured: (message: string) => void,
) {
  const { t } = useT();
  const current = useRef({ session, onError });
  current.current = { session, onError };
  const [setup, setSetup] = useState<NotificationSetup>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reviewRequired, setReviewRequired] = useState(false);
  const descriptionId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const saving = useRef(false);
  useEffect(() => {
    if (!native) return;
    let alive = true;
    const pending = new Set<string>();
    const unsubscribe = subscribeAgentNotifications((event) => {
      const key = `${event.sessionId || event.paneId}:${event.kind}`;
      if (pending.has(key)) return;
      pending.add(key);
      void (async () => {
        if (!alive) return;
        if (event.remote) {
          await api("notify_agent", {
            kind: event.kind,
            paneId: event.paneId,
            context: event.remote.context
              .replace(/[\x00-\x1f\x7f-\x9f]/g, "")
              .slice(0, 300),
            source: event.source,
            remote: true,
            remoteAgent: event.remote.agent,
          });
          return;
        }
        if (runningTerminal(event.paneId)?.sessionId !== event.sessionId)
          return;
        const context = notificationContext(
          current.current.session,
          event.paneId,
        );
        if (context === null) return;
        await api("notify_agent", {
          kind: event.kind,
          paneId: event.paneId,
          context,
          source: event.source,
          sessionId: event.sessionId,
          notificationId: event.notificationId,
        });
      })()
        .catch((error) => {
          if (alive)
            reportNotificationError(
              t("Could not save notification: {error}", {
                error: errorMessage(error),
              }),
            );
        })
        .finally(() => pending.delete(key));
    });
    let inspecting = false;
    const stop = listen("agent-notification-setup", () => {
      if (inspecting || saving.current) return;
      if (document.querySelector("dialog[open]")) {
        current.current.onError(
          t("Close the current dialog before configuring agent notifications."),
        );
        return;
      }
      inspecting = true;
      void api<NotificationSetup>("inspect_agent_notifications")
        .then((next) => {
          if (!alive) return;
          if (document.querySelector("dialog[open]")) {
            current.current.onError(
              t(
                "Close the current dialog and try configuring agent notifications again.",
              ),
            );
            return;
          }
          setError("");
          setReviewRequired(false);
          setSetup(next);
        })
        .catch((error) => {
          if (alive) current.current.onError(errorMessage(error));
        })
        .finally(() => {
          inspecting = false;
        });
    });
    void stop.catch((error) => {
      if (alive) current.current.onError(errorMessage(error));
    });
    return () => {
      alive = false;
      unsubscribe();
      void stop.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);

  const save = async () => {
    if (!setup || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      if (reviewRequired) {
        setSetup(await api<NotificationSetup>("inspect_agent_notifications"));
        setReviewRequired(false);
        return;
      }
      await api("enable_agent_notifications", {
        path: setup.path,
        revision: setup.revision,
      });
      const granted =
        (await isPermissionGranted()) ||
        (await requestPermission()) === "granted";
      setSetup(undefined);
      onConfigured(
        granted
          ? t(
              "Claude Code notifications are configured. Start a new Claude Code session to apply the hooks.",
            )
          : t(
              "Claude Code hooks are configured, but notifications are blocked. Allow Lomi notifications in your system settings.",
            ),
      );
    } catch (error) {
      setError(errorMessage(error));
      setReviewRequired(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return {
    dialog: setup && (
      <Modal
        title={t("Configure Claude Code notifications")}
        descriptionId={descriptionId}
        initialFocus={cancel}
        className="cli-title-dialog"
        closeDisabled={busy}
        onClose={() => {
          if (!busy) setSetup(undefined);
        }}
      >
        <div className="dialog-form dialog-layout">
          <div className="dialog-content">
            <div className="cli-title-description" id={descriptionId}>
              <p>
                {setup.configured
                  ? t(
                      "Lomi notification hooks are already configured. You can check notification permission below.",
                    )
                  : t(
                      "Add hooks that notify Lomi when Claude Code finishes responding or needs your input. They only send signals inside Lomi terminals.",
                    )}
              </p>
              <p>
                <code>{setup.path}</code>
              </p>
              <p>
                {t(
                  "Existing settings and hooks are preserved. A backup is created before changing the file.",
                )}
              </p>
              <p>
                {t(
                  "This configures local Claude Code sessions using this file. Start a new Claude Code session afterward. You can turn alerts off in Settings → Notifications.",
                )}
              </p>
            </div>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </div>
          <div className="dialog-actions">
            <button
              ref={cancel}
              type="button"
              className="button"
              disabled={busy}
              onClick={() => setSetup(undefined)}
            >
              {t("Cancel")}
            </button>
            <button
              type="button"
              className="button button-primary"
              disabled={busy}
              onClick={() => void save()}
            >
              {busy
                ? t("Configuring…")
                : reviewRequired
                  ? t("Review again")
                  : setup.configured
                    ? t("Check permission")
                    : t("Enable integration")}
            </button>
          </div>
        </div>
      </Modal>
    ),
  };
}
