import "./voice-bar-overlay.css";
import { useEffect, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { LoaderCircle, Mic } from "../icons";
import { native } from "../api";
import { themeAppliedEvent } from "../theme/runtime";
import {
  formatElapsed,
  overlayOrientation,
  splitPreviewText,
  type OverlayOrientation,
  type OverlayPreview,
  type OverlaySnapshot,
} from "./voice-bar-model";

// Canvas geometry: 11 bars × 3 px + 10 gaps × 3 px = 63 px (long axis)
const BAR_COUNT = 11;
const BAR_SIZE = 3; // bar width (horiz) or height (vert) in px
const BAR_GAP = 3; // gap between adjacent bars
const CANVAS_LONG = BAR_COUNT * BAR_SIZE + (BAR_COUNT - 1) * BAR_GAP; // 63 px
const CANVAS_SHORT = 20; // cross-axis dimension

// Amplitude profile – tallest at center (index 5), gaussian-like
const PROFILE = [
  0.24, 0.42, 0.64, 0.84, 0.96, 1.0, 0.96, 0.84, 0.64, 0.42, 0.24,
] as const;

const DEFAULT_SNAPSHOT: OverlaySnapshot = {
  phase: "idle",
  position: "top",
  visible: true,
  startedAtMs: 0,
  preview: null,
};

export default function VoiceBarOverlay() {
  const [snapshot, setSnapshot] = useState<OverlaySnapshot>(DEFAULT_SNAPSHOT);
  const snapshotRef = useRef<OverlaySnapshot>(DEFAULT_SNAPSHOT);
  const levelRef = useRef(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wakeRef = useRef<() => void>(() => {});
  const [elapsed, setElapsed] = useState<number | null>(null);
  const [orientation, setOrientation] =
    useState<OverlayOrientation>("horizontal");

  // --- Backend event listeners ---
  useEffect(() => {
    let disposed = false;
    let timerHandle: number | null = null;
    let recordingStartedAt = 0;

    const stopTimer = () => {
      if (timerHandle !== null) {
        window.clearInterval(timerHandle);
        timerHandle = null;
      }
    };

    const applySnapshot = (next: OverlaySnapshot) => {
      // Re-read shared theme snapshot whenever state updates (covers WKWebView cross-window storage).
      window.dispatchEvent(new Event("lomi-overlay-resync-theme"));
      snapshotRef.current = next;
      setSnapshot(next);
      setOrientation(overlayOrientation(next.position));

      if (next.phase === "recording") {
        const startedAt = next.startedAtMs || Date.now();
        recordingStartedAt = startedAt;
        const tick = () =>
          setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
        tick();
        stopTimer();
        timerHandle = window.setInterval(tick, 500);
      } else if (next.phase === "transcribing") {
        // Freeze recorded duration once when recognition begins so bar geometry stays stable.
        levelRef.current = 0;
        stopTimer();
        if (recordingStartedAt > 0) {
          setElapsed(
            Math.max(0, Math.floor((Date.now() - recordingStartedAt) / 1000)),
          );
          recordingStartedAt = 0;
        }
      } else {
        levelRef.current = 0;
        recordingStartedAt = 0;
        stopTimer();
        setElapsed(null);
      }
      wakeRef.current();
    };

    // Production path: Tauri IPC events
    let unlistenState: Promise<() => void> | null = null;
    let unlistenLevel: Promise<() => void> | null = null;
    let unlistenPreview: Promise<() => void> | null = null;
    let unlistenTheme: Promise<() => void> | null = null;

    if (native) {
      unlistenState = listen<OverlaySnapshot>("stt-overlay-state", (e) =>
        applySnapshot(e.payload),
      );
      unlistenLevel = listen<number>("stt-overlay-level", (e) => {
        levelRef.current = e.payload;
        wakeRef.current();
      });
      unlistenPreview = listen<OverlayPreview | null>(
        "stt-overlay-preview",
        (e) => {
          const snap = { ...snapshotRef.current, preview: e.payload };
          snapshotRef.current = snap;
          setSnapshot(snap);
        },
      );
      unlistenTheme = listen("theme-changed", () => {
        window.dispatchEvent(new Event("lomi-overlay-resync-theme"));
      });
      void Promise.all([
        unlistenState,
        unlistenLevel,
        unlistenPreview,
        unlistenTheme,
      ]).then(() => {
        if (!disposed) void emit("stt-overlay-ready").catch(() => {});
      });
    }

    // Dev path: CustomEvent from Playwright / browser preview
    let onDevState: ((e: Event) => void) | null = null;
    if (import.meta.env.DEV && !native) {
      onDevState = (e: Event) => {
        const detail = (e as CustomEvent<OverlaySnapshot & { level?: number }>)
          .detail;
        applySnapshot(detail);
        if (typeof detail.level === "number") {
          levelRef.current = detail.level;
          wakeRef.current();
        }
      };
      window.addEventListener("lomi-dev-overlay-state", onDevState);
    }

    return () => {
      disposed = true;
      stopTimer();
      if (onDevState)
        window.removeEventListener("lomi-dev-overlay-state", onDevState);
      unlistenState?.then((fn) => fn());
      unlistenLevel?.then((fn) => fn());
      unlistenPreview?.then((fn) => fn());
      unlistenTheme?.then((fn) => fn());
    };
  }, []);

  // --- Canvas animation (re-runs when orientation changes) ---
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Physical canvas dimensions
    const isHoriz = orientation === "horizontal";
    const W = isHoriz ? CANVAS_LONG : CANVAS_SHORT;
    const H = isHoriz ? CANVAS_SHORT : CANVAS_LONG;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    ctx.scale(dpr, dpr);

    // Theme-sourced colors (refreshed on themeAppliedEvent)
    let colorPrimary = "";
    let colorAccent = "";
    let colorVariant = "";
    let colorMuted = "";

    const readColors = () => {
      const s = getComputedStyle(document.documentElement);
      colorPrimary = s.getPropertyValue("--color-primary").trim();
      colorAccent = s.getPropertyValue("--color-accent-text").trim();
      colorVariant = s.getPropertyValue("--color-surface-variant-text").trim();
      colorMuted = s.getPropertyValue("--color-muted-text").trim();
    };
    readColors();

    const onThemeApplied = () => {
      readColors();
      wake();
    };
    window.addEventListener(themeAppliedEvent, onThemeApplied);

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reduceMotion = motionQuery.matches;

    // Energy trail: trail[d] for d = 0 (center) … 5 (edge)
    const trail = new Float32Array(6);

    let raf = 0;
    let running = false;

    // Draw a single bar: vertical rect (horizontal orientation)
    const drawBarH = (i: number, h: number, fill: string, alpha: number) => {
      const x = i * (BAR_SIZE + BAR_GAP);
      const y = (H - h) / 2;
      const r = Math.min(BAR_SIZE, h) / 2;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = fill;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, BAR_SIZE, h, r);
      else ctx.rect(x, y, BAR_SIZE, h);
      ctx.fill();
      ctx.globalAlpha = 1;
    };

    // Draw a single bar: horizontal rect (vertical orientation)
    const drawBarV = (i: number, w: number, fill: string, alpha: number) => {
      const y = i * (BAR_SIZE + BAR_GAP);
      const x = (W - w) / 2;
      const r = Math.min(BAR_SIZE, w) / 2;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = fill;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, w, BAR_SIZE, r);
      else ctx.rect(x, y, w, BAR_SIZE);
      ctx.fill();
      ctx.globalAlpha = 1;
    };

    const frame = (timestamp: number) => {
      ctx.clearRect(0, 0, W, H);

      const snap = snapshotRef.current;
      // When the overlay window is hidden (pre-warmed), render a static idle frame
      const phase = snap.visible ? snap.phase : "idle";
      const rawLevel = levelRef.current;
      const clamped = Math.min(Math.max(rawLevel, 0), 1);

      // Target energy for recording; zero for all other phases
      const target = phase === "recording" ? Math.pow(clamped, 1.45) : 0;

      // Propagate energy outward from center (d=0) to edges (d=5)
      trail[0] += (target - trail[0]) * 0.4;
      for (let d = 1; d <= 5; d++) {
        trail[d] += (trail[d - 1] - trail[d]) * Math.max(0.08, 0.3 - d * 0.04);
      }

      let stillMoving = false;

      for (let i = 0; i < BAR_COUNT; i++) {
        const d = Math.abs(i - 5);
        const prof = PROFILE[i];
        let size: number;
        let fill: string;
        let alpha: number;

        if (phase === "recording") {
          const energy = trail[d] * prof;
          if (energy > 0.03) {
            // Harmonic micro-oscillation disabled for reduced motion
            const osc = reduceMotion
              ? 0
              : Math.sin(timestamp / 180 + i * 0.4) * 0.03 * energy;
            size = Math.max(BAR_SIZE, 3 + (energy + osc) * 16);
          } else {
            size = BAR_SIZE; // silence: 3×3 quiet dot
          }
          fill = energy > 0.03 ? colorPrimary : colorVariant;
          alpha = energy > 0.03 ? Math.min(1, 0.7 + energy * 0.3) : 0.38;
          stillMoving = true;
        } else if (phase === "transcribing") {
          const wave = reduceMotion
            ? 0.5
            : (Math.sin((timestamp / 1000 + d * 0.18) * Math.PI * 2) + 1) / 2;
          size = BAR_SIZE + wave * 13 * prof;
          fill = colorAccent;
          alpha = 0.5 + wave * 0.5;
          if (!reduceMotion) stillMoving = true;
        } else if (phase === "starting") {
          const pulse = reduceMotion
            ? 0.5
            : (Math.sin((timestamp / 1400 + i * 0.08) * Math.PI * 2) + 1) / 2;
          size = BAR_SIZE + pulse * 4 * prof;
          fill = colorMuted;
          alpha = 0.45 + pulse * 0.35;
          if (!reduceMotion) stillMoving = true;
        } else {
          // idle
          size = BAR_SIZE;
          fill = colorVariant;
          alpha = 0.38;
        }

        if (isHoriz) drawBarH(i, size, fill, alpha);
        else drawBarV(i, size, fill, alpha);
      }

      // Stop loop when window is hidden (draw static frame and pause)
      if (!snap.visible) {
        running = false;
        return;
      }

      // Stop when animation has fully settled
      const trailSettled = trail.every((v) => Math.abs(v) < 0.002);
      if (!stillMoving && trailSettled) {
        running = false;
        return;
      }

      raf = requestAnimationFrame(frame);
    };

    const wake = () => {
      if (running) return;
      running = true;
      raf = requestAnimationFrame(frame);
    };
    wakeRef.current = wake;

    const onMotionChange = (e: MediaQueryListEvent) => {
      reduceMotion = e.matches;
      wake();
    };
    motionQuery.addEventListener("change", onMotionChange);

    wake();

    return () => {
      window.removeEventListener(themeAppliedEvent, onThemeApplied);
      motionQuery.removeEventListener("change", onMotionChange);
      wakeRef.current = () => {};
      running = false;
      cancelAnimationFrame(raf);
    };
  }, [orientation]);

  const preview = splitPreviewText(snapshot.preview);
  const showBubble =
    (snapshot.phase === "recording" || snapshot.phase === "transcribing") &&
    preview !== null;

  return (
    <div
      className="stt-voicebar-root"
      data-position={snapshot.position}
      role="status"
      aria-live="off"
    >
      {/* Wavebar pill */}
      <div
        className="stt-wavebar"
        data-orientation={orientation}
        data-phase={snapshot.phase}
      >
        <div className="stt-wavebar-badge" data-phase={snapshot.phase}>
          {snapshot.phase === "transcribing" ? (
            <LoaderCircle size={13} className="stt-wavebar-spin" />
          ) : (
            <Mic size={13} />
          )}
        </div>
        <canvas ref={canvasRef} className="stt-wavebar-canvas" />
        {(snapshot.phase === "recording" ||
          snapshot.phase === "transcribing") &&
          elapsed !== null && (
            <>
              <div className="stt-wavebar-sep" />
              <span className="stt-wavebar-time">{formatElapsed(elapsed)}</span>
            </>
          )}
      </div>

      {/* Live speech bubble */}
      {showBubble && (
        <div className="stt-wavebar-bubble" data-phase={snapshot.phase}>
          <div className="stt-wavebar-bubble-body">
            {preview.truncated && (
              <span className="stt-wavebar-truncated-prefix">…</span>
            )}
            {preview.stable}
            <span className="stt-wavebar-tentative">{preview.tentative}</span>
            <span className="stt-wavebar-caret" aria-hidden="true" />
          </div>
        </div>
      )}
    </div>
  );
}
