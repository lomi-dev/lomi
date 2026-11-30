import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { initializeAppearance } from "./theme/runtime";
import { initializeLocale, t } from "./i18n";
import { macOS, native } from "./api";
import { trackRemoteActivity } from "./remote-activity";
import { QuitHint } from "./QuitHint";
import "./styles.css";
import "./content-ui.css";
import "./workflow-ui.css";
import "./dialog-ui.css";
import "./settings.css";

const App = lazy(() => import("./App"));

window.addEventListener("contextmenu", (event) => event.preventDefault(), {
  capture: true,
});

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
