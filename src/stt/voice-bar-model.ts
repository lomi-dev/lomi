// Pure model helpers for VoiceBarOverlay – no DOM dependencies, fully testable.

export type OverlayPhase = "idle" | "starting" | "recording" | "transcribing";
export type OverlayPosition = "top" | "bottom" | "left" | "right";

export interface OverlayPreview {
  text: string;
  tentative: string;
}

export interface OverlaySnapshot {
  phase: OverlayPhase;
  position: OverlayPosition;
  visible: boolean;
  startedAtMs: number;
  preview: OverlayPreview | null;
}

export type OverlayOrientation = "horizontal" | "vertical";

/** Maps overlay position to bar orientation. */
export function overlayOrientation(
  position: OverlayPosition,
): OverlayOrientation {
  return position === "left" || position === "right"
    ? "vertical"
    : "horizontal";
}

/** Formats elapsed seconds as M:SS, or H:MM:SS when >= 1 hour. */
export function formatElapsed(secs: number): string {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

export const WAVEBAR_PREVIEW_MAX_CHARS = 220;

/**
 * Splits preview into stable (confirmed) and tentative (in-progress) segments,
 * keeping the last maxChars characters of the combined string. Mirrors the logic
 * in PreviewText (MicStatusButton.tsx). Returns null when both parts are blank.
 */
export function splitPreviewText(
  preview: OverlayPreview | null | undefined,
  maxChars = WAVEBAR_PREVIEW_MAX_CHARS,
): { truncated: boolean; stable: string; tentative: string } | null {
  if (!preview) return null;
  const { text, tentative } = preview;
  if (!text.trim() && !tentative.trim()) return null;

  // Join exactly as PreviewText does: add a space separator only when both are non-empty.
  const joined = text && tentative ? `${text} ${tentative}` : text || tentative;
  const cut = Math.max(0, joined.length - maxChars);
  const stableEnd = Math.max(cut, joined.length - tentative.length);
  return {
    truncated: cut > 0,
    stable: joined.slice(cut, stableEnd),
    tentative: joined.slice(stableEnd),
  };
}
