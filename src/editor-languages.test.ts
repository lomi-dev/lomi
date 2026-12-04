import assert from "node:assert/strict";
import test from "node:test";
import type { LanguageSupport } from "@codemirror/language";
import { editorLanguage, loadEditorLanguage } from "./editor-languages.ts";

const parse = async (filename: string, code: string) => {
  const support = (await loadEditorLanguage(
    editorLanguage(filename)!,
  )) as LanguageSupport;
  return support.language.parser.parse(code).toString();
};

test("TypeScript files read <T> as a type, not a JSX tag", async () => {
  for (const file of ["a.ts", "a.mts", "a.cts"]) {
    assert.doesNotMatch(await parse(file, "const id = <T>(x: T) => x;"), /JSX/);
    assert.doesNotMatch(await parse(file, "const n = <Foo>value;"), /JSX/);
  }
});

test("TSX and JavaScript files keep JSX", async () => {
  for (const file of ["a.tsx", "a.js", "a.jsx"]) {
    assert.match(await parse(file, "const el = <div />;"), /JSX/);
  }
});
