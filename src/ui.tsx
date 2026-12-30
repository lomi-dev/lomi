import { useEffect, useId, useLayoutEffect, useRef } from "react";
import type { ButtonHTMLAttributes, ReactNode, RefObject } from "react";
import { ChevronRight, CircleAlert, Minus, Square, X } from "./icons";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { errorMessage, macOS, native } from "./api";
import { useProtectedTheme } from "./useProtectedTheme";
import { t, useT } from "./i18n";

export function DisclosureSummary({ children }: { children: ReactNode }) {
  return (
    <summary className="disclosure-summary">
      <ChevronRight
        size={14}
        className="disclosure-summary-icon"
        aria-hidden="true"
      />
      <span className="disclosure-summary-content">{children}</span>
    </summary>
  );
}

export function IconButton({
  title,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return (
    <button
      type="button"
      className="icon-button"
      title={title}
      aria-label={title}
      {...props}
    >
      {children}
    </button>
  );
}

export function WindowControls({
  onError,
}: {
  onError: (message: string) => void;
}) {
  useT();
  if (native && macOS) return null;
  const act = (action: "minimize" | "toggleMaximize" | "close") => {
    if (native)
      void getCurrentWindow()
        [action]()
        .catch((error) => onError(errorMessage(error)));
  };
  return (
    <div className="window-controls">
      <IconButton
        title={t("Minimize window")}
        disabled={!native}
        onClick={() => act("minimize")}
      >
        <Minus size={14} iconId="chrome-minimize" />
      </IconButton>
      <IconButton
        title={t("Maximize or restore window")}
        disabled={!native}
        onClick={() => act("toggleMaximize")}
      >
        <Square size={12} iconId="chrome-maximize" />
      </IconButton>
      <IconButton
        title={t("Close window")}
        disabled={!native}
        onClick={() => act("close")}
      >
        <X size={15} iconId="chrome-close" />
      </IconButton>
    </div>
  );
}

export function Modal({
  title,
  children,
  onClose,
  wide = false,
  className = "",
  descriptionId,
  initialFocus,
  role = "dialog",
  tone,
  protectTheme = false,
  closeDisabled = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  className?: string;
  descriptionId?: string;
  initialFocus?: RefObject<HTMLElement | null>;
  role?: "dialog" | "alertdialog";
  tone?: "warning" | "danger";
  protectTheme?: boolean;
  closeDisabled?: boolean;
}) {
  useT();
  useProtectedTheme(protectTheme);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    initialFocus?.current?.focus();
    // Close before DOM removal so the dialog can restore focus to its trigger.
    return () => element?.close();
  }, [initialFocus]);
  return (
    <dialog
      ref={dialog}
      className={`modal${wide ? " modal-wide" : ""}${className ? ` ${className}` : ""}`}
      role={role}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      data-tone={tone}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!closeDisabled) onClose();
      }}
      onClick={(event) => {
        if (!closeDisabled && event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-surface">
        <header className="modal-header">
          {tone && (
            <span className="modal-symbol" aria-hidden="true">
              <CircleAlert size={21} />
            </span>
          )}
          <h2 id={titleId}>{title}</h2>
          <IconButton
            className="icon-button modal-close"
            title={t("Close dialog")}
            disabled={closeDisabled}
            onClick={onClose}
          >
            <X size={16} iconId="dialog-close" />
          </IconButton>
        </header>
        {children}
      </div>
    </dialog>
  );
}

/** Puts an open popover on the side of its trigger that has room for it. */
export function placePopup(
  button: HTMLElement,
  popup: HTMLElement,
  align: "start" | "end" = "start",
) {
  const rect = button.getBoundingClientRect();
  popup.style.maxHeight = "";
  const below = Math.max(0, innerHeight - rect.bottom - 12);
  const above = Math.max(0, rect.top - 12);
  const upwards = below < popup.scrollHeight && above > below;
  popup.style.maxHeight = `min(var(--select-menu-max-height, 320px), ${upwards ? above : below}px)`;
  const left = align === "end" ? rect.right - popup.offsetWidth : rect.left;
  popup.style.left = `${Math.max(8, Math.min(left, innerWidth - popup.offsetWidth - 8))}px`;
  popup.style.top = `${upwards ? rect.top - popup.offsetHeight - 4 : rect.bottom + 4}px`;
}

export function Menu({
  children,
  onClose,
  className = "",
}: {
  children: ReactNode;
  onClose: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (
        !ref.current?.contains(event.target as Node) &&
        !(event.target as Element).closest?.("[data-menu-trigger]")
      )
        onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [onClose]);
  return (
    <div ref={ref} className={`menu ${className}`}>
      {children}
    </div>
  );
}
