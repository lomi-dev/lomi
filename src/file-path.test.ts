import assert from "node:assert/strict";
import { test } from "node:test";
import { displayPath, parentPath, samePath } from "./file-path.ts";

test("displayed paths drop the Windows verbatim prefix only", () => {
  assert.equal(displayPath("\\\\?\\C:\\Users\\me\\app"), "C:\\Users\\me\\app");
  assert.equal(
    displayPath("\\\\?\\UNC\\server\\share\\app"),
    "\\\\server\\share\\app",
  );
  assert.equal(displayPath("C:\\Users\\me\\app"), "C:\\Users\\me\\app");
  assert.equal(displayPath("/Users/me/app"), "/Users/me/app");
});

test("same paths match across Windows separators only", () => {
  const windows = "C:\\Users\\me\\app";
  assert.equal(samePath("src/a", "src\\a", windows), true);
  assert.equal(samePath("src\\a\\", "src/a", windows), true);
  assert.equal(samePath("src/a", "src/b", windows), false);
  assert.equal(samePath("", "", windows), true);
  // On Unix a backslash is part of a file name, not a separator.
  assert.equal(samePath("src/a", "src\\a", "/Users/me/app"), false);
  assert.equal(samePath("src/a/", "src/a", "/Users/me/app"), true);
});

test("a new item next to a nested Windows file targets its folder", () => {
  // read_directory joins with `\` on Windows. The context menu takes the
  // file's parent with parentPath, which returns `/`.
  const root = "C:\\Users\\me\\app";
  const folder = "src\\a";
  const creation = parentPath("src\\a\\b.ts", root);
  assert.equal(samePath(creation, folder, root), true);
  assert.equal(samePath(creation, "src", root), false);
  assert.equal(
    samePath(
      parentPath("src/a/b.ts", "/Users/me/app"),
      "src/a",
      "/Users/me/app",
    ),
    true,
  );
});
