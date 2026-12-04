import assert from "node:assert/strict";
import test from "node:test";
import { history, isolateHistory, redo, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import {
  lineEndingHistory,
  lineEndings,
  readEditorText,
  writeEditorText,
} from "./editor-text.ts";

function open(content: string) {
  const parsed = readEditorText(content);
  return EditorState.create({
    doc: parsed.doc,
    extensions: [
      history({ joinToEvent: () => true }),
      lineEndings.init(() => parsed.lineEndings),
      lineEndingHistory,
    ],
  });
}

function removeLine(state: EditorState, number: number, isolate = false) {
  const { from, to } = state.doc.line(number);
  return state.update({
    changes: { from, to: to + 1 },
    annotations: isolate ? isolateHistory.of("full") : [],
  }).state;
}

function run(command: typeof undo, state: EditorState) {
  assert.ok(
    command({ state, dispatch: (transaction) => (state = transaction.state) }),
  );
  return state;
}

const mixed = "one\r\na\nb\ntwo\r\nlast";

test("undoes and redoes a group of edits with the same line endings", () => {
  let state = removeLine(removeLine(open(mixed), 2), 2);
  for (let round = 0; round < 3; round++) {
    state = run(undo, state);
    assert.equal(writeEditorText(state), mixed);
    state = run(redo, state);
    assert.equal(writeEditorText(state), "one\r\ntwo\r\nlast");
  }
});

test("undoes and redoes separate edits with the same line endings", () => {
  let state = removeLine(removeLine(open(mixed), 2, true), 2, true);
  for (let round = 0; round < 3; round++) {
    state = run(undo, state);
    assert.equal(writeEditorText(state), "one\r\nb\ntwo\r\nlast");
    state = run(undo, state);
    assert.equal(writeEditorText(state), mixed);
    state = run(redo, state);
    assert.equal(writeEditorText(state), "one\r\nb\ntwo\r\nlast");
    state = run(redo, state);
    assert.equal(writeEditorText(state), "one\r\ntwo\r\nlast");
  }
});
