import { useT } from "./i18n";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { syncSettingsSheet } from "./settings-sheet";

// Settings render as a modal sheet over the workbench. The element stays
// mounted while closed so pages keep their drafts between openings, and an
// open <dialog> also makes native browser views step aside.
export default function SettingsDialog({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    // showModal() on a page dialog focuses its close button, so one Space
    // would close it. Give focus back to the field in a page dialog.
    const active = element.ownerDocument.activeElement;
    if (
      !open &&
      element.open &&
      active instanceof HTMLElement &&
      element.contains(active) &&
      active.closest("dialog") !== element
    )
      restore.current = active;
    syncSettingsSheet(element, open);
    if (open && restore.current) {
      if (restore.current.isConnected) restore.current.focus();
      restore.current = null;
    }
  }, [open]);
  return (
    <dialog
      ref={dialog}
      className="settings-dialog"
      aria-label={t("Settings")}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {children}
    </dialog>
  );
}
