type Dialog = Pick<HTMLDialogElement, "open" | "showModal" | "close">;

// Opens or closes the Settings <dialog> to match the Settings state.
export function syncSettingsSheet(sheet: Dialog, open: boolean) {
  if (open && !sheet.open) sheet.showModal();
  if (!open && sheet.open) sheet.close();
}
