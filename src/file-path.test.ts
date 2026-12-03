import assert from "node:assert/strict";
import { test } from "node:test";
import { displayPath } from "./file-path.ts";

test("displayed paths drop the Windows verbatim prefix only", () => {
  assert.equal(displayPath("\\\\?\\C:\\Users\\me\\app"), "C:\\Users\\me\\app");
  assert.equal(
    displayPath("\\\\?\\UNC\\server\\share\\app"),
    "\\\\server\\share\\app",
  );
  assert.equal(displayPath("C:\\Users\\me\\app"), "C:\\Users\\me\\app");
  assert.equal(displayPath("/Users/me/app"), "/Users/me/app");
});
