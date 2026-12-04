/** The parts of a paste's `DataTransfer` the composer reads. */
export interface PasteData {
  files: ArrayLike<File>;
  getData(format: string): string;
}

/** Images a paste attaches instead of inserting its text. */
export function pastedImages(data: PasteData): File[] {
  return Array.from(data.files).filter((file) =>
    file.type.startsWith("image/"),
  );
}
