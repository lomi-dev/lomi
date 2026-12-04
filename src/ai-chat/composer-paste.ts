/** The parts of a paste's `DataTransfer` the composer reads. */
export interface PasteData {
  files: ArrayLike<File>;
  getData(format: string): string;
}

/**
 * Images a paste attaches instead of inserting its text. Spreadsheets such
 * as Excel also put a picture of the copied cells on the clipboard, so a
 * table with text pastes as text.
 */
export function pastedImages(data: PasteData): File[] {
  const table =
    data.getData("text/plain").trim() !== "" &&
    /<table[\s>]/i.test(data.getData("text/html"));
  if (table) return [];
  return Array.from(data.files).filter((file) =>
    file.type.startsWith("image/"),
  );
}
