import assert from "node:assert/strict";
import { test } from "node:test";
import { backdropClose } from "./dialog-backdrop.ts";

const dialog = new EventTarget();
const field = new EventTarget();
const on = (target: EventTarget) => ({ target, currentTarget: dialog });

// Replays one press, release and the click the browser sends after them.
function closes(down: EventTarget, up: EventTarget, click: EventTarget) {
  let closed = false;
  const handlers = backdropClose({ current: false }, () => (closed = true));
  handlers.onPointerDown(on(down));
  handlers.onPointerUp(on(up));
  handlers.onClick(on(click));
  return closed;
}

test("only a press and release on the backdrop close the dialog", () => {
  assert.equal(closes(dialog, dialog, dialog), true);
  // Dragged out of a field: the click goes to the common ancestor.
  assert.equal(closes(field, dialog, dialog), false);
  assert.equal(closes(dialog, field, dialog), false);
  assert.equal(closes(field, field, field), false);
});

test("a click without a press on the backdrop does not close", () => {
  let closed = false;
  const handlers = backdropClose({ current: false }, () => (closed = true));
  handlers.onClick(on(dialog));
  assert.equal(closed, false);
});
