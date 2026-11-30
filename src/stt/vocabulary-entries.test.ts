import assert from "node:assert/strict";
import test from "node:test";
import {
  addVocabulary,
  parseVocabulary,
  vocabularyLine,
} from "./vocabulary-entries.ts";

const limits = { entries: 2, line: 40 };

test("round-trips the native line format", () => {
  const entries = parseVocabulary("Lomi\n\n Tauri = tory,  tałri \nx = a=b");
  assert.deepEqual(entries, [
    { term: "Lomi", heard: [] },
    { term: "Tauri", heard: ["tory", "tałri"] },
    { term: "x", heard: ["a=b"] },
  ]);
  assert.deepEqual(entries.map(vocabularyLine), [
    "Lomi",
    "Tauri = tory, tałri",
    "x = a=b",
  ]);
});

test("merges a repeated term and skips known misheard forms", () => {
  const entries = parseVocabulary("Tauri = tory");
  assert.deepEqual(addVocabulary(entries, "tauri", "Tory, tałri", limits), [
    { term: "Tauri", heard: ["tory", "tałri"] },
  ]);
});

test("refuses empty terms, '=' in a term, a full list and long lines", () => {
  const one = parseVocabulary("Lomi");
  assert.equal(addVocabulary(one, "  ", "", limits), null);
  assert.equal(addVocabulary(one, "a = b", "", limits), null);
  assert.equal(addVocabulary(one, "x".repeat(41), "", limits), null);
  const full = parseVocabulary("a\nb");
  assert.equal(addVocabulary(full, "c", "", limits), null);
  assert.ok(addVocabulary(full, "a", "z", limits));
});
