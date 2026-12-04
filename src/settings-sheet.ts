type Dialog = Pick<HTMLDialogElement, "open" | "showModal" | "close">;

// Opens or closes the Settings <dialog> to match the Settings state.
// The sheet stays mounted while closed, and so do the dialogs its pages
// opened. Such a dialog would stay open but invisible, and as a modal it
// would block every click and shortcut, so it closes and opens with the
// sheet. close() fires no cancel event, so no onClose runs, the dialog
// stays mounted and its typed input is there when Settings opens again.
export function syncSettingsSheet(
  sheet: Dialog & { querySelectorAll(selectors: "dialog"): ArrayLike<Dialog> },
  open: boolean,
) {
  const children = Array.from(sheet.querySelectorAll("dialog"));
  if (open && !sheet.open) {
    sheet.showModal();
    // Document order keeps a confirmation above the dialog that opened it.
    for (const child of children) if (!child.open) child.showModal();
  }
  if (!open && sheet.open) {
    for (const child of children.reverse()) if (child.open) child.close();
    sheet.close();
  }
}
