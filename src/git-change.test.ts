import assert from "node:assert/strict";
import { test } from "node:test";
import { isStaged } from "./git-change.ts";

const staged = (codes: string[]) =>
  codes.filter((code) =>
    isStaged({
      path: "file.txt",
      originalPath: null,
      index: code[0],
      worktree: code[1],
    }),
  );

test("staged changes are the ones with an index letter", () => {
  const codes = ["M ", "MM", "A ", "AM", "AD", "D ", "R ", "RM", "C ", "T "];
  assert.deepEqual(staged(codes), codes);
  assert.deepEqual(staged([" M", " D", "??", "!!"]), []);
});

test("merge conflicts are not staged", () => {
  assert.deepEqual(staged(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]), []);
});
