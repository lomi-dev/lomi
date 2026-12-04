import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("./thread.css", import.meta.url), "utf8");

// A reply gets content-visibility only when it stops streaming. It needs a
// remembered height by then, or the view jumps up when the reply ends.
test("every message remembers its height, streaming or not", () => {
  assert.match(
    css,
    /(?:^|\n)\.thread-msg\s*\{[^}]*contain-intrinsic-size:\s*auto\b/,
  );
});
