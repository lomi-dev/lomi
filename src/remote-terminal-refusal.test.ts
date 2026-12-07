import assert from "node:assert/strict";
import { test } from "node:test";
import { refusalNotice } from "./remote-terminal-refusal.ts";

test("explains a refused keystroke once, and only after a refused claim", () => {
  const notice = refusalNotice();
  assert.equal(notice(false), false);
  assert.equal(notice(true), true);
  assert.equal(notice(true), false);
});
