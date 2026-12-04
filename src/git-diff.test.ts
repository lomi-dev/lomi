import assert from "node:assert/strict";
import { test } from "node:test";
import type { GitStatus } from "./api.ts";
import { diffStatusKey } from "./git-diff.ts";

const status = (index: string, worktree: string): GitStatus[] => [
  {
    root: "/repo",
    branch: "main",
    changes: [{ path: "a.txt", originalPath: null, index, worktree }],
  } as GitStatus,
];

test("a diff tab key changes when its file is staged, discarded or committed", () => {
  const edited = diffStatusKey(status(" ", "M"), "/repo", "a.txt");
  const staged = diffStatusKey(status("M", " "), "/repo", "a.txt");
  const clean = diffStatusKey([], "/repo", "a.txt");
  assert.equal(edited, " M");
  assert.equal(staged, "M ");
  assert.equal(clean, "");
  assert.notEqual(edited, staged);
  assert.notEqual(edited, clean);
});

test("a diff tab key ignores other files and other repositories", () => {
  assert.equal(diffStatusKey(status(" ", "M"), "/repo", "b.txt"), "");
  assert.equal(diffStatusKey(status(" ", "M"), "/other", "a.txt"), "");
});
