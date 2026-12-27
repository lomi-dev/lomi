import { useSyncExternalStore } from "react";
import { useT } from "./i18n";
import Select from "./Select";
import {
  editorViewSettings,
  subscribeEditorViewSettings,
  updateEditorViewSettings,
  type EditorViewSettings,
} from "./editor-view-settings";
import { SettingRow, SettingsPage, SettingsSection } from "./settings-ui";

type Toggle = {
  [K in keyof EditorViewSettings]: EditorViewSettings[K] extends boolean
    ? K
    : never;
}[keyof EditorViewSettings];

const servers =
  "typescript-language-server, rust-analyzer, pyright, gopls, clangd, vscode-langservers-extracted, yaml-language-server";

export default function EditorSettingsPage() {
  const { t } = useT();
  const settings = useSyncExternalStore(
    subscribeEditorViewSettings,
    editorViewSettings,
  );
  const toggle = (name: Toggle, label: string, description?: string) => (
    <SettingRow label={label} description={description}>
      <input
        type="checkbox"
        role="switch"
        className="settings-switch"
        aria-label={label}
        checked={settings[name]}
        onChange={(event) =>
          updateEditorViewSettings({ [name]: event.target.checked })
        }
      />
    </SettingRow>
  );
  return (
    <SettingsPage title={t("Editor")}>
      <SettingsSection title={t("Saving")}>
        <SettingRow
          label={t("Auto save")}
          description={t(
            "After a delay saves one second after you stop typing. Files with disk conflicts are never saved automatically.",
          )}
        >
          <Select
            aria-label={t("Auto save")}
            value={settings.autoSave}
            onChange={(value) =>
              updateEditorViewSettings({
                autoSave: value as EditorViewSettings["autoSave"],
              })
            }
            options={[
              { value: "off", label: t("Off") },
              { value: "afterDelay", label: t("After a delay") },
              { value: "onFocusChange", label: t("When focus changes") },
            ]}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title={t("Display")}>
        {toggle("minimap", t("Minimap"))}
        {toggle("indentGuides", t("Indent guides"))}
        {toggle("bracketPairColors", t("Bracket pair colors"))}
        {toggle(
          "stickyScroll",
          t("Sticky scroll"),
          t("Keeps the lines of enclosing blocks at the top while scrolling."),
        )}
        {toggle(
          "breadcrumbs",
          t("Breadcrumbs"),
          t(
            "Shows the file path and the symbols around the cursor above the editor.",
          ),
        )}
        <SettingRow label={t("Render whitespace")}>
          <Select
            aria-label={t("Render whitespace")}
            value={settings.whitespace}
            onChange={(value) =>
              updateEditorViewSettings({
                whitespace: value as EditorViewSettings["whitespace"],
              })
            }
            options={[
              { value: "none", label: t("None") },
              { value: "trailing", label: t("Trailing") },
              { value: "all", label: t("All") },
            ]}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title={t("Code intelligence")}>
        {toggle(
          "languageServers",
          t("Language servers"),
          t(
            "Completion, hover, errors, go to definition (F12), references (Shift+F12), rename (F2) and formatting (Shift+Alt+F) from language servers installed on this computer. Lomi never installs them. Supported: {servers}. Servers can run code from the project, such as build scripts, so turn this on only for projects you trust.",
            { servers },
          ),
        )}
      </SettingsSection>
    </SettingsPage>
  );
}
