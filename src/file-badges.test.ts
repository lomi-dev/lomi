import assert from "node:assert/strict";
import test from "node:test";
import { fileBadge } from "./file-badges.ts";

const badge = (path: string) => {
  const found = fileBadge(path);
  return typeof found === "object" ? found : assert.fail(path);
};

test("known extensions share a badge, whatever the case or folder", () => {
  assert.ok(badge("/w/init.lua").logo);
  assert.equal(badge("C:\\w\\INIT.LUA"), badge("/w/init.lua"));
  assert.equal(badge("a/board.test.mts"), badge("b.ts"));
  assert.equal(badge(".eslintrc.json").text, "{}");
});

test("other extensions fall back to their first letters", () => {
  assert.equal(badge("a.ini").text, "In");
  assert.equal(badge("a.constructor").text, "Co");
  assert.equal(badge("a.d").text, "D");
});

test("pictures and files without an extension have no badge", () => {
  assert.equal(fileBadge("/w/photo.PNG"), "image");
  assert.equal(fileBadge("logo.svg"), "image");
  for (const path of ["Makefile", ".gitignore", "/v1.2/LICENSE", "name.", ""])
    assert.equal(fileBadge(path), undefined);
});
