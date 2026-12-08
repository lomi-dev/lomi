/** What the embedded Host accepts as a workspace logo (`WORKSPACE_LOGO_BYTES`, `LogoMime`). */
const MAX_BYTES = 128 * 1024;
const MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
  "image/x-icon",
]);

/** The `{mime, data}` the Host takes for a picked logo data URL; `null` (automatic logo) when it is missing, unsupported or too big. */
export function hostLogoImage(
  dataUrl: string | null | undefined,
): { mime: string; data: string } | null {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(
    dataUrl ?? "",
  );
  if (!match || !MIMES.has(match[1])) return null;
  const data = match[2];
  const bytes = (data.length * 3) / 4 - (data.match(/=*$/)?.[0].length ?? 0);
  return Number.isInteger(bytes) && bytes > 0 && bytes <= MAX_BYTES
    ? { mime: match[1], data }
    : null;
}
