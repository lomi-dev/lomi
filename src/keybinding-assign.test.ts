import assert from "node:assert/strict";
import test from "node:test";
import {
  actions,
  assignShortcut,
  bindingConflict,
  restoreKeybindings,
  type ShortcutAction,
} from "./keybindings.ts";

const plugin: ShortcutAction = {
  id: "acme.run",
  label: "Run",
  description: "",
  group: "Acme",
  shortcut: "Ctrl+Shift+KeyY",
};
// keybindings.json still holds the shortcut of a plugin that was removed.
const saved = restoreKeybindings(
  { version: 1, bindings: { "acme.run": "Ctrl+Shift+KeyY" } },
  false,
  [],
);

test("a removed plugin command gives its key to a new assignment", () => {
  const next = assignShortcut(
    saved,
    actions,
    "openSettings",
    "Ctrl+Shift+KeyY",
  );
  assert.equal(
    bindingConflict(next, "openSettings", "Ctrl+Shift+KeyY"),
    undefined,
  );
  assert.equal(next.openSettings, "Ctrl+Shift+KeyY");
  assert.equal(Object.hasOwn(next, "acme.run"), false);
  // Installing the plugin again must not refuse the file.
  const restored = restoreKeybindings({ version: 1, bindings: next }, false, [
    plugin,
  ]);
  assert.equal(restored.openSettings, "Ctrl+Shift+KeyY");
  assert.equal(restored["acme.run"], null);
});

test("an installed plugin command keeps its key", () => {
  const next = assignShortcut(
    saved,
    [...actions, plugin],
    "openSettings",
    "Ctrl+Shift+KeyY",
  );
  assert.equal(
    bindingConflict(next, "openSettings", "Ctrl+Shift+KeyY"),
    "acme.run",
  );
});

test("a removed plugin command keeps a key nobody asks for", () => {
  const next = assignShortcut(
    saved,
    actions,
    "openSettings",
    "Ctrl+Shift+KeyO",
  );
  assert.equal(next["acme.run"], "Ctrl+Shift+KeyY");
});
