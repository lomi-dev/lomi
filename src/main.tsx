import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { initializeAppearance, syncOverlayTheme } from "./theme/runtime";
import { initializeLocale, t } from "./i18n";
import { macOS, native } from "./api";
import { trackRemoteActivity } from "./remote-activity";
import { QuitHint } from "./QuitHint";
import VoiceBarOverlay from "./stt/VoiceBarOverlay";
import "./styles.css";
import "./content-ui.css";
import "./workflow-ui.css";
import "./dialog-ui.css";
import "./device-pairing.css";
import "./settings.css";

const App = lazy(() => import("./App"));

let isSttOverlay = false;
if (native) {
  try {
    isSttOverlay = getCurrentWindow().label === "stt-overlay";
  } catch {
    isSttOverlay = false;
  }
}
// Dev-only browser preview: append ?stt-overlay-preview to the URL
if (!isSttOverlay && import.meta.env.DEV) {
  isSttOverlay = new URLSearchParams(window.location.search).has(
    "stt-overlay-preview",
  );
}

window.addEventListener("contextmenu", (event) => event.preventDefault(), {
  capture: true,
});

if (isSttOverlay) {
  document.documentElement.dataset.window = "stt-overlay";
  // Keep compositor-level transparency; must survive theme token injection
  document.documentElement.style.setProperty(
    "background",
    "transparent",
    "important",
  );
  document.body.style.setProperty("background", "transparent", "important");

  // Sync theme tokens from the main window (zero-flash: runs synchronously)
  syncOverlayTheme(); // cleanup not needed for window lifetime

  // Sync locale with the main window
  void initializeLocale();
  window.addEventListener("storage", (e) => {
    if (e.key === "lomi.locale.v1") void initializeLocale();
  });

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <VoiceBarOverlay />
    </StrictMode>,
  );
} else {
  initializeAppearance();
  trackRemoteActivity();
  if (native && macOS) document.documentElement.dataset.platform = "macos";

  // The dictionary must be ready before the first paint to avoid an English flash.
  void initializeLocale().then(() =>
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <Suspense
          fallback={
            <main className="empty-message">{t("Opening workspace…")}</main>
          }
        >
          <App />
          {native && macOS && <QuitHint />}
        </Suspense>
      </StrictMode>,
    ),
  );
}
