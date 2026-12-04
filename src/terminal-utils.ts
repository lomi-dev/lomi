import type { IBufferLine } from "@xterm/xterm";

export function* inputChunks(text: string, size = 16_384): Generator<string> {
  for (let offset = 0; offset < text.length;) {
    let end = Math.min(offset + size, text.length);
    // JSON strings cannot contain the unpaired surrogate from a split emoji.
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    if (end === offset) end = Math.min(offset + 2, text.length);
    yield text.slice(offset, end);
    offset = end;
  }
}

/** Drops ESC and other control characters so pasted text cannot leave bracketed paste. */
export function sanitizePaste(text: string): string {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
}

/** The directory of a `file://localhost/...` OSC 7 report (Lomi's shell integration); anything else is untrusted. */
export function osc7Directory(
  value: string,
  windowsPaths: boolean,
): string | null {
  try {
    const url = new URL(value);
    // WHATWG URL folds `file://localhost/` to an empty host, so check the raw prefix too.
    if (
      url.protocol !== "file:" ||
      url.hostname !== "" ||
      !/^file:\/\/localhost\//i.test(value)
    )
      return null;
    let directory = decodeURIComponent(url.pathname);
    if (windowsPaths && /^\/[a-z]:/i.test(directory))
      directory = directory.slice(1);
    return directory && !/[\x00-\x1f]/.test(directory) ? directory : null;
  } catch {
    return null;
  }
}

/** An OSC 8 link opens only on Ctrl/Cmd+click and only for http(s). */
export function oscLinkAllowed(
  event: { ctrlKey: boolean; metaKey: boolean },
  uri: string,
): boolean {
  return (event.ctrlKey || event.metaKey) && /^https?:\/\//i.test(uri);
}

/**
 * Where the typed text in a row ends. A right prompt (zsh RPROMPT, fish
 * right prompt) is drawn after a cursor jump, so the cells before it were
 * never written. Typed blanks are written cells.
 */
export function typedEnd(line: IBufferLine, from: number): number {
  let end = from;
  for (; end < line.length; end++) {
    const cell = line.getCell(end);
    // The second half of a wide character has no text and no width.
    if (!cell || (!cell.getChars() && cell.getWidth() !== 0)) break;
  }
  return end;
}
