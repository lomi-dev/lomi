import assert from "node:assert/strict";
import test from "node:test";
import { threadTitle } from "./thread-title.ts";

test("threadTitle uses the first line of the message", () => {
  assert.equal(
    threadTitle("  Explain this error\nmore text"),
    "Explain this error",
  );
  assert.equal(threadTitle(" \n "), "New chat");
  assert.equal([...threadTitle("é".repeat(80))].length, 60);
});

test("threadTitle turns control characters into spaces", () => {
  assert.equal(
    threadTitle("Why is this row wrong? Ann\t31\tOslo\r\nBob\t42\tRiga"),
    "Why is this row wrong? Ann 31 Oslo",
  );
  assert.equal(threadTitle("a\u0000\u0007b\u0085c\t"), "a b c");
  assert.equal(threadTitle("\u0007\t\nsecond line"), "New chat");
  assert.doesNotMatch(
    threadTitle(`${"x".repeat(59)}\t${"y".repeat(9)}`),
    /\p{Cc}/u,
  );
});
