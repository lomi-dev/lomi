import assert from "node:assert/strict";
import test from "node:test";
import {
  actions,
  defaultKeybindings,
  restoreKeybindings,
  type Keybindings,
} from "./keybindings.ts";

for (const mac of [false, true])
  test(`new default shortcuts keep saved ones (${mac ? "macOS" : "other"})`, () => {
    const defaults = defaultKeybindings(mac);
    for (const { id } of actions) {
      const taken = defaults[id];
      if (!taken || id === "openSettings") continue;
      // A file from a version without this action, whose key the user took.
      const saved: Partial<Keybindings> = { ...defaults, openSettings: taken };
      delete saved[id];
      const result = restoreKeybindings({ version: 1, bindings: saved }, mac);
      assert.equal(result.openSettings, taken);
      assert.equal(result[id], null, id);
    }
  });

test("plugin defaults cannot take a built-in key", () => {
  const defaults = defaultKeybindings();
  for (const { id } of actions) {
    const result = restoreKeybindings(null, false, [
      {
        id: "acme.run",
        label: "Run",
        description: "",
        group: "Acme",
        shortcut: defaults[id],
      },
    ]);
    assert.equal(result[id], defaults[id]);
    assert.equal(result["acme.run"], null);
  }
});

test("two equal saved shortcuts are still rejected", () => {
  assert.throws(
    () =>
      restoreKeybindings({
        version: 1,
        bindings: { openSettings: "Ctrl+KeyW", closeTerminal: "Ctrl+KeyW" },
      }),
    /conflict/,
  );
});
