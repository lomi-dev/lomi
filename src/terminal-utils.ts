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

/**
 * Checks an OSC 7 directory before the terminal adopts it. A WSL report is a
 * Linux path that the Windows host cannot see, so it is held to what the WSL
 * launch takes (`wsl --cd`, an absolute Linux path) instead of the host check.
 */
export function osc7DirectoryCheck(
  directory: string,
  wsl: boolean,
  validateOnHost: (path: string) => Promise<unknown>,
): Promise<unknown> {
  if (!wsl) return validateOnHost(directory);
  return directory.startsWith("/")
    ? Promise.resolve()
    : Promise.reject(new Error("WSL reports need an absolute Linux path."));
}

/** An OSC 8 link opens only on Ctrl/Cmd+click and only for http(s). */
export function oscLinkAllowed(
  event: { ctrlKey: boolean; metaKey: boolean },
  uri: string,
): boolean {
  return (event.ctrlKey || event.metaKey) && /^https?:\/\//i.test(uri);
}
