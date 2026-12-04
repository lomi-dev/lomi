import assert from "node:assert/strict";
import test from "node:test";
import { actionFitsPanel } from "./panel-actions.ts";

test("chat shortcuts leave their keys to other panels", () => {
  for (const action of ["focusChat", "chatModelPicker"] as const) {
    assert.equal(actionFitsPanel(action, "thread"), true);
    for (const panel of ["file", "terminal", "browser", "diff", undefined])
      assert.equal(actionFitsPanel(action, panel), false);
  }
});

test("editor and terminal shortcuts need their own panel", () => {
  for (const [action, own, other] of [
    ["saveFile", "file", "terminal"],
    ["searchTerminal", "terminal", "thread"],
  ] as const) {
    assert.equal(actionFitsPanel(action, own), true);
    assert.equal(actionFitsPanel(action, other), false);
  }
});

test("other shortcuts work in every panel", () => {
  for (const panel of ["file", "thread", undefined])
    assert.equal(actionFitsPanel("newChat", panel), true);
});
