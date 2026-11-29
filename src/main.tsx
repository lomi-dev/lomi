import { lazy, StrictMode, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { readRemoteV2ViewReference } from "../../remote-web/src/remote-v2-view-reference";
import { initializeAppearance } from "./theme/runtime";
import { initializeLocale, t, useT } from "./i18n";
import { api, macOS, native } from "./api";
import { trackRemoteActivity } from "./remote-activity";
import { SettingsNotice } from "./settings-ui";
import { QuitHint } from "./QuitHint";
import "./styles.css";
import "./content-ui.css";
import "./workflow-ui.css";
import "./dialog-ui.css";
import "./settings.css";

const App = lazy(() => import("./App"));
const DesktopRemote = lazy(() =>
  import("./desktop-remote").then(({ DesktopRemote }) => ({
    default: DesktopRemote,
  })),
);
const remoteViewParams = new URLSearchParams(location.search);
const remoteV2View =
  remoteViewParams.has("host") || remoteViewParams.has("workspace");

window.addEventListener("contextmenu", (event) => event.preventDefault(), {
  capture: true,
});

initializeAppearance();
if (!remoteV2View) trackRemoteActivity();
if (native && macOS) document.documentElement.dataset.platform = "macos";

const reference = remoteV2View
  ? readRemoteV2ViewReference(location.search)
  : undefined;
// The thread id is 32 hex characters (the Host's); anything else opens the workspace only.
const thread = remoteViewParams.get("thread");
const initialTarget =
  reference && thread && /^[0-9a-f]{32}$/i.test(thread)
    ? { ...reference, threadId: thread }
    : reference;

function RemoteV2ViewEntry() {
  useT();
  const [capability, setCapability] = useState<
    "loading" | "available" | "unavailable"
  >(native ? "loading" : "unavailable");

  useEffect(() => {
    if (!native) return;
    let current = true;
    void api<{ workspaceBackend: "local" | "shared-host" }>(
      "desktop_runtime_info",
    )
      .then((info) => {
        if (current)
          setCapability(
            info.workspaceBackend === "shared-host"
              ? "available"
              : "unavailable",
          );
      })
      .catch(() => {
        if (current) setCapability("unavailable");
      });
    return () => {
      current = false;
    };
  }, []);

  if (capability === "loading")
    return (
      <SettingsNotice>{t("Checking remote workspace support…")}</SettingsNotice>
    );
  if (capability === "unavailable")
    return (
      <SettingsNotice>
        {t("Remote is disabled in this version of Lomi.")}
      </SettingsNotice>
    );
  return (
    <DesktopRemote available entry="workspace" initialTarget={initialTarget} />
  );
}

// The dictionary must be ready before the first paint to avoid an English flash.
void initializeLocale().then(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Suspense
        fallback={
          <main className="empty-message">{t("Opening workspace…")}</main>
        }
      >
        {remoteV2View ? <RemoteV2ViewEntry /> : <App />}
        {native && macOS && !remoteV2View && <QuitHint />}
      </Suspense>
    </StrictMode>,
  ),
);
