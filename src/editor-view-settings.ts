/** Editor display and save behavior, stored in webview storage. */
export interface EditorViewSettings {
  autoSave: "off" | "afterDelay" | "onFocusChange";
  minimap: boolean;
  indentGuides: boolean;
  bracketPairColors: boolean;
  whitespace: "none" | "trailing" | "all";
  stickyScroll: boolean;
  breadcrumbs: boolean;
  languageServers: boolean;
}

export const defaultEditorViewSettings: EditorViewSettings = {
  autoSave: "off",
  minimap: true,
  indentGuides: true,
  bracketPairColors: true,
  whitespace: "none",
  stickyScroll: true,
  breadcrumbs: true,
  // Servers can run project code (build scripts, plugins): opt in.
  languageServers: false,
};

const storageKey = "lomi.editorView";
const listeners = new Set<() => void>();
let current = load();

function load(): EditorViewSettings {
  const result = { ...defaultEditorViewSettings };
  try {
    const data: unknown = JSON.parse(
      globalThis.localStorage?.getItem(storageKey) ?? "null",
    );
    if (data && typeof data === "object")
      for (const [key, value] of Object.entries(data)) {
        const fallback = (
          defaultEditorViewSettings as unknown as Record<string, unknown>
        )[key];
        if (typeof fallback === typeof value && isAllowed(key, value))
          (result as unknown as Record<string, unknown>)[key] = value;
      }
  } catch {
    // Unreadable storage falls back to defaults.
  }
  return result;
}

function isAllowed(key: string, value: unknown) {
  if (key === "autoSave")
    return ["off", "afterDelay", "onFocusChange"].includes(value as string);
  if (key === "whitespace")
    return ["none", "trailing", "all"].includes(value as string);
  return typeof value === "boolean";
}

export function editorViewSettings(): EditorViewSettings {
  return current;
}

export function updateEditorViewSettings(patch: Partial<EditorViewSettings>) {
  current = { ...current, ...patch };
  try {
    globalThis.localStorage?.setItem(storageKey, JSON.stringify(current));
  } catch {
    // Settings still apply for this session.
  }
  for (const listener of listeners) listener();
}

export function subscribeEditorViewSettings(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
