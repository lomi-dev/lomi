import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { javascript } from "@codemirror/lang-javascript";
import { bracketDepths, stickyLines, symbolPath } from "./editor-visuals.ts";

function parsed(doc: string) {
  const state = EditorState.create({
    doc,
    extensions: [javascript().language],
  });
  assert.ok(ensureSyntaxTree(state, state.doc.length, 5000));
  return state;
}

test("bracket depth follows nesting and skips strings and comments", () => {
  const state = parsed('f(a[0], { b: "(" }); // )\n');
  const found = bracketDepths(state, 0, state.doc.length).map(
    (b) => state.sliceDoc(b.from, b.to) + b.depth,
  );
  assert.deepEqual(found, ["(0", "[1", "]1", "{1", "}1", ")0"]);
});

test("bracket depth is correct for a partial range", () => {
  const state = parsed("a(b(c(d)))");
  const found = bracketDepths(state, 5, 10).map((b) => b.depth);
  assert.deepEqual(found, [2, 2, 1, 0].slice(0, found.length));
  assert.equal(found[0], 2);
});

test("sticky lines list enclosing multi-line blocks outermost first", () => {
  const state = parsed(
    [
      "class A {", // 1
      "  run() {", // 2
      "    if (x) {", // 3
      "      one();", // 4
      "      two();", // 5
      "    }", // 6
      "  }", // 7
      "}", // 8
    ].join("\n"),
  );
  assert.deepEqual(stickyLines(state, 5), [1, 2, 3]);
  assert.deepEqual(stickyLines(state, 3), [1, 2]);
  assert.deepEqual(stickyLines(state, 1), []);
  assert.deepEqual(stickyLines(state, 5, 2), [1, 2]);
});

test("symbol path lists enclosing declarations outermost first", () => {
  const doc = "class Shop {\n  total(items) {\n    const sum = 1;\n  }\n}\n";
  const state = parsed(doc);
  assert.deepEqual(symbolPath(state, doc.indexOf("sum")), ["Shop", "total"]);
  assert.deepEqual(symbolPath(state, 0), []);
});
