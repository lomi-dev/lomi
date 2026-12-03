import { useEffect, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { X } from "lucide-react";
import { api, native } from "./api";
import { notificationAction } from "./app-notifications";
import { subscribeApplicationNotifications } from "./app-notifications";
import { t, useT } from "./i18n";
import type { InboxNotification, NotificationSnapshot } from "./notifications";

export interface ToastAction {
  label: string;
  primary?: boolean;
  run: () => void | Promise<unknown>;
}
export interface Toast {
  /** The same id replaces a shown toast instead of stacking a second one. */
  id: string;
  title: string;
  body?: string;
  kind?: InboxNotification["kind"];
  actions?: ToastAction[];
  /** Milliseconds on screen; 0 keeps it until an action or the close button. */
  timeout?: number;
  /** False hides the close button: the toast stays until one of its actions runs. */
  dismissible?: boolean;
  onClose?: () => void;
}

const MAX_TOASTS = 4;
let toasts: Toast[] = [];
const listeners = new Set<() => void>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const publish = () => {
  for (const listener of listeners) listener();
};

export function showToast(toast: Toast) {
  clearTimeout(timers.get(toast.id));
  timers.delete(toast.id);
  toasts = [toast, ...toasts.filter((item) => item.id !== toast.id)];
  // Over the limit the oldest closable toasts go the way a dismissal does; one that waits for
  // an answer (not dismissible) is never pushed out.
  const evicted: Toast[] = [];
  for (let i = toasts.length - 1; toasts.length > MAX_TOASTS && i > 0; i--)
    if (toasts[i].dismissible !== false) evicted.push(...toasts.splice(i, 1));
  for (const item of evicted) {
    clearTimeout(timers.get(item.id));
    timers.delete(item.id);
  }
  const timeout = toast.timeout ?? (toast.actions?.length ? 0 : 6000);
  if (timeout > 0)
    timers.set(
      toast.id,
      setTimeout(() => dismissToast(toast.id), timeout),
    );
  publish();
  for (const item of evicted) item.onClose?.();
}

export function dismissToast(id: string) {
  const toast = toasts.find((item) => item.id === id);
  if (!toast) return;
  clearTimeout(timers.get(id));
  timers.delete(id);
  toasts = toasts.filter((item) => item !== toast);
  publish();
  toast.onClose?.();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const snapshot = () => toasts;

/** Inbox entries a dedicated toast already covers (the device approval toast). */
const COVERED = new Set(["A device asks for control"]);

/**
 * New inbox notifications pop up as toasts too. Only items that arrive while the app runs:
 * the first snapshot is the history and stays in the notification center.
 */
function useInboxToasts() {
  useEffect(() => {
    if (!native) return;
    let seen: Set<string> | undefined;
    let active = true;
    const accept = ({ items }: NotificationSnapshot) => {
      if (!seen) {
        seen = new Set(items.map((item) => item.id));
        return;
      }
      for (const item of [...items].reverse()) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        if (item.read || COVERED.has(item.title)) continue;
        const action = item.action
          ? notificationAction(item.action)
          : undefined;
        const markRead = () =>
          void api("mark_notifications_read", { ids: [item.id] }).catch(
            () => {},
          );
        showToast({
          id: `inbox-${item.id}`,
          title: item.title,
          body: item.body,
          kind: item.kind,
          timeout: 8000,
          actions: action
            ? [
                {
                  label: action.label,
                  primary: true,
                  run: async () => {
                    markRead();
                    await action.run();
                  },
                },
              ]
            : undefined,
        });
      }
    };
    const stopApplications = subscribeApplicationNotifications(accept);
    let stopEvents: (() => void) | undefined;
    void (async () => {
      try {
        accept(await api<NotificationSnapshot>("load_notifications"));
        const unlisten = await listen<NotificationSnapshot>(
          "notifications-changed",
          ({ payload }) => accept(payload),
        );
        if (active) stopEvents = unlisten;
        else unlisten();
      } catch {
        // The notification center reports storage errors; toasts are only a mirror.
      }
    })();
    return () => {
      active = false;
      stopApplications();
      stopEvents?.();
    };
  }, []);
}

/** Toasts in the top-right corner of the work area. Mount once per window. */
export function ToastViewport() {
  useT();
  useInboxToasts();
  const items = useSyncExternalStore(subscribe, snapshot);
  if (!items.length) return null;
  return (
    <section
      className="toast-viewport"
      aria-label={t("Notifications")}
      aria-live="polite"
    >
      {items.map((toast) => (
        <article
          key={toast.id}
          className="toast"
          data-kind={toast.kind ?? "info"}
          role={toast.actions?.length ? "alertdialog" : "status"}
          aria-label={toast.title}
        >
          <div className="toast-text">
            <strong>{toast.title}</strong>
            {toast.body && <p>{toast.body}</p>}
            {!!toast.actions?.length && (
              <div className="toast-actions">
                {toast.actions.map((action) => (
                  <button
                    key={action.label}
                    type="button"
                    className={`button${action.primary ? " button-primary" : ""}`}
                    onClick={() => {
                      dismissToast(toast.id);
                      void action.run();
                    }}
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          {toast.dismissible !== false && (
            <button
              type="button"
              className="toast-close"
              aria-label={t("Dismiss")}
              title={t("Dismiss")}
              onClick={() => dismissToast(toast.id)}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </article>
      ))}
    </section>
  );
}
