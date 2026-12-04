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

test("paste of a folder onto itself stays in place", () => {
  const folder = { root: "/work/project", relative: "docs" };
  assert.equal(pastesInPlace(folder, "/work/project", "docs"), true);
  assert.equal(pastesInPlace(folder, "/work/project", ""), true);
  assert.equal(pastesInPlace(folder, "/work/project", "docs/sub"), false);
  assert.equal(pastesInPlace(folder, "/work/project", "docs2"), false);

  const windows = { root: "C:\\work\\project", relative: "src\\docs" };
  assert.equal(pastesInPlace(windows, "C:\\work\\project", "src/docs"), true);
});
