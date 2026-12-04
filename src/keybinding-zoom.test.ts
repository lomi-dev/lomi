import assert from "node:assert/strict";
import test from "node:test";
import {
  actionForEvent,
  defaultKeybindings,
  type KeyEvent,
} from "./keybindings.ts";

const press = (code: string, key: string, mods: Partial<KeyEvent> = {}) => ({
  code,
  key,
  ctrlKey: true,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

test("zoom out follows the minus sign on any layout", () => {
  const bindings = defaultKeybindings(false);
  // US: "-" is Minus. German and Swiss: Slash. French AZERTY: Digit6.
  assert.equal(actionForEvent(press("Minus", "-"), bindings), "zoomOut");
  assert.equal(actionForEvent(press("Slash", "-"), bindings), "zoomOut");
  assert.equal(actionForEvent(press("Digit6", "-"), bindings), "zoomOut");
  assert.equal(
    actionForEvent(press("NumpadSubtract", "-"), bindings),
    "zoomOut",
  );
  // The physical Minus key still matches its binding whatever it types.
  assert.equal(actionForEvent(press("Minus", "ß"), bindings), "zoomOut");
  assert.equal(
    actionForEvent(press("Slash", "-", { shiftKey: true }), bindings),
    undefined,
  );

  const mac = defaultKeybindings(true);
  assert.equal(
    actionForEvent(press("Slash", "-", { ctrlKey: false, metaKey: true }), mac),
    "zoomOut",
  );
  assert.equal(actionForEvent(press("Slash", "-"), mac), undefined);
});

test("explicit shortcuts win over the minus alias", () => {
  const bindings = defaultKeybindings(false);
  const custom = { ...bindings, zoomOut: "Ctrl+Alt+Minus" };
  assert.equal(
    actionForEvent(press("Slash", "-", { altKey: true }), custom),
    "zoomOut",
  );
  assert.equal(actionForEvent(press("Slash", "-"), custom), undefined);
  const taken = { ...bindings, "acme.run": "Ctrl+Slash" };
  assert.equal(actionForEvent(press("Slash", "-"), taken), "acme.run");
});
