import assert from "node:assert/strict";
import test from "node:test";
import { insertNewline } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { lineEndings, readEditorText, writeEditorText } from "./editor-text.ts";

function open(content: string, cursor = 0) {
  const parsed = readEditorText(content);
  return EditorState.create({
    doc: parsed.doc,
    selection: { anchor: cursor },
    extensions: [lineEndings.init(() => parsed.lineEndings)],
  });
}

function enter(state: EditorState) {
  assert.ok(
    insertNewline({
      state,
      dispatch: (transaction) => (state = transaction.state),
    }),
  );
  return state;
}

function reopen(state: EditorState) {
  return readEditorText(writeEditorText(state)).doc;
}

test("keeps an empty line typed between CR and LF after saving", () => {
  const log = "10%\r100%\nDone\n";
  const state = enter(open(log, log.indexOf("\n")));
  assert.equal(state.doc.toString(), "10%\n100%\n\nDone\n");
  assert.equal(reopen(state), state.doc.toString());
});

test("keeps a line emptied between CR and LF after saving", () => {
  const state = open("x\ny\rz\nw\n");
  const cleared = state.update({ changes: { from: 4, to: 5 } }).state;
  assert.equal(reopen(cleared), "x\ny\n\nw\n");
});

test("saves unchanged mixed line endings byte for byte", () => {
  for (const content of ["a\rb\nc", "a\r\r\nb\n", "\r\n\r\n\n", "a\n\rb\r"])
    assert.equal(writeEditorText(open(content)), content);
});
