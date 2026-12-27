import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { history, redo, undo } from "@codemirror/commands";
import {
  lineEndingHistory,
  lineEndings,
  readEditorText,
  replaceEditorText,
  writeEditorText,
} from "./editor-text.ts";

function editor(content: string) {
  const parsed = readEditorText(content);
  let state = EditorState.create({
    doc: parsed.doc,
    extensions: [
      history(),
      lineEndings.init(() => parsed.lineEndings),
      lineEndingHistory,
    ],
  });
  const dispatch = (transaction: { state: EditorState }) => {
    state = transaction.state;
  };
  return {
    get state() {
      return state;
    },
    apply: (content: string) =>
      dispatch(state.update(replaceEditorText(state, content))),
    undo: () => undo({ state, dispatch }),
    redo: () => redo({ state, dispatch }),
  };
}

test("a disk replacement is one undoable step with exact line endings", () => {
  const view = editor("a\nb\nc\n");
  view.apply("a\r\nB\r\nc\r\nd\r\n");
  assert.equal(writeEditorText(view.state), "a\r\nB\r\nc\r\nd\r\n");
  assert.ok(view.undo());
  assert.equal(writeEditorText(view.state), "a\nb\nc\n");
  assert.ok(view.redo());
  assert.equal(writeEditorText(view.state), "a\r\nB\r\nc\r\nd\r\n");
});

test("a minimal change keeps the cursor after the edited region", () => {
  const view = editor("one\ntwo\nthree");
  const end = view.state.doc.length;
  const moved = view.state.update({ selection: { anchor: end } }).state;
  const change = replaceEditorText(moved, "one\nTWO!\nthree");
  assert.deepEqual(change.changes, { from: 4, to: 7, insert: "TWO!" });
  assert.equal(moved.update(change).state.selection.main.head, end + 1);
});

test("identical content changes nothing", () => {
  const view = editor("same\n");
  view.apply("same\n");
  assert.equal(view.undo(), false);
});
