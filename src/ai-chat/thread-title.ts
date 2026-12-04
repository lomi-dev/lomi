// Rust's valid_title refuses control characters, so tabs pasted from
// spreadsheets or logs become spaces. \p{Cc} matches char::is_control.
export const threadTitle = (text: string) =>
  [
    ...(text
      .trim()
      .split(/\r?\n/)[0]
      .replace(/\p{Cc}+/gu, " ")
      .trim() || "New chat"),
  ]
    .slice(0, 60)
    .join("");
