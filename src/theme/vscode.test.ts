import assert from "node:assert/strict";
import test from "node:test";
import { parseThemeText, resolveTheme } from "./format.ts";

const load = (vscode: object) =>
  parseThemeText(JSON.stringify({ version: 2, name: "Test", vscode }));
// The parser returns objects without a prototype.
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

test("VS Code themes ignore unknown font style words", () => {
  const manifest = load({
    tokenColors: [
      { scope: "comment", settings: { fontStyle: "normal" } },
      { scope: "keyword", settings: { fontStyle: "regular italic" } },
      { scope: "string", settings: { fontStyle: 1 } },
    ],
    semanticTokenColors: {
      type: { fontStyle: "normal" },
      method: { fontStyle: 1 },
    },
  });
  const syntax = resolveTheme(manifest, "dark").editor!.syntax!;
  assert.equal(syntax.comment?.fontStyle, "normal");
  assert.equal(syntax.keyword?.fontStyle, "italic");
  assert.equal(syntax.string?.fontStyle, "normal");
  assert.deepEqual(plain(manifest.vscode!.semanticTokenColors), {
    type: { fontStyle: "normal" },
    method: {},
  });
});

test("VS Code themes skip unusable colors and keep the rest", () => {
  const manifest = load({
    colors: {
      "editor.background": "#112233",
      "editor.foreground": "default",
      "diffEditor.move.border": "",
      "symbolIcon.constantForeground": ["#aff5b4"],
      "inputValidation.infoBackground": "#00c6ea599ff",
    },
    tokenColors: [
      { scope: "comment", settings: { foreground: "#445566" } },
      { scope: "comment", settings: { foreground: "inherit" } },
      { scope: "keyword", settings: { foreground: "white" } },
    ],
    semanticTokenColors: {
      type: "white",
      variable: "#778899",
      method: { foreground: "inherit", bold: true },
    },
  });
  const values = resolveTheme(manifest, "dark");
  assert.equal(values.tokens!["--editor-background"], "#112233");
  assert.equal(values.editor!.syntax!.comment?.color, "#445566");
  assert.equal(
    values.editor!.syntax!.keyword?.color,
    "var(--editor-foreground)",
  );
  assert.deepEqual(plain(manifest.vscode!.colors), {
    "editor.background": "#112233",
    "editor.foreground": "default",
  });
  assert.deepEqual(plain(manifest.vscode!.semanticTokenColors), {
    variable: "#778899",
    method: { bold: true },
  });
});

test("VS Code themes with the wrong shape are still refused", () => {
  assert.throws(() => load({ colors: [] }));
  assert.throws(() => load({ tokenColors: {} }));
  assert.throws(() => load({ include: "./base.json" }));
});
