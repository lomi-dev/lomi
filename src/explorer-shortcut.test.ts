import assert from "node:assert/strict";
import { test } from "node:test";
import { shortcutLetter } from "./explorer-model.ts";

test("file shortcut letters follow the physical key on non-Latin layouts", () => {
  assert.equal(shortcutLetter({ key: "в", code: "KeyD" }), "d");
  assert.equal(shortcutLetter({ key: "С", code: "KeyC" }), "c");
  assert.equal(shortcutLetter({ key: "χ", code: "KeyX" }), "x");
});

test("file shortcut letters keep the typed Latin letter", () => {
  assert.equal(shortcutLetter({ key: "d", code: "KeyD" }), "d");
  assert.equal(shortcutLetter({ key: "C", code: "KeyC" }), "c");
  // Dvorak types "c" on the physical I key and "e" on the D key.
  assert.equal(shortcutLetter({ key: "c", code: "KeyI" }), "c");
  assert.equal(shortcutLetter({ key: "e", code: "KeyD" }), "e");
  assert.equal(shortcutLetter({ key: "F2", code: "F2" }), "f2");
});

test("file shortcut letters keep diacritics and punctuation", () => {
  // Turkish F and Neo2 type "ö" on the physical X key, Neo2 types "ä" on
  // the C key and BÉPO types "." on the V key.
  assert.equal(shortcutLetter({ key: "ö", code: "KeyX" }), "ö");
  assert.equal(shortcutLetter({ key: ".", code: "KeyV" }), ".");
  assert.equal(shortcutLetter({ key: "ä", code: "KeyC" }), "ä");
});
