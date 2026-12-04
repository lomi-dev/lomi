import assert from "node:assert/strict";
import { test } from "node:test";
import { pastesInPlace } from "./explorer-model.ts";

test("paste into the source's own folder stays in place", () => {
  const file = { root: "/work/project", relative: "docs/notes.md" };
  assert.equal(pastesInPlace(file, "/work/project", "docs"), true);
  assert.equal(pastesInPlace(file, "/work/project", "docs/"), true);
  assert.equal(pastesInPlace(file, "/work/project", "other"), false);
  assert.equal(pastesInPlace(file, "/work/other", "docs"), false);

  const windows = { root: "C:\\work\\project", relative: "docs\\notes.md" };
  assert.equal(pastesInPlace(windows, "C:\\work\\project", "docs"), true);
});
