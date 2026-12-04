import assert from "node:assert/strict";
import { test } from "node:test";
import type { GitStatus } from "./api.ts";
import { explorerGitStatuses, gitStatusKey } from "./explorer-model.ts";

// macOS apps often store "й" as "и" plus a combining mark, while Git with
// core.precomposeunicode lists the same name as one composed letter.
const decomposed = (path: string) => path.normalize("NFD");
const status = (path: string): GitStatus => ({
  root: "/p",
  branch: "main",
  changes: [{ path, originalPath: null, index: " ", worktree: "M" }],
});

test("macOS Git colours match names in either Unicode form", () => {
  const statuses = explorerGitStatuses(status("Проекты й/чай.txt"), "/p", true);
  const file = decomposed("/p/Проекты й/чай.txt");
  assert.equal(statuses.get(gitStatusKey(file, true)), "M");
  assert.equal(statuses.get(gitStatusKey("/p/Проекты й/чай.txt", true)), "M");
  assert.equal(
    statuses.get(gitStatusKey(decomposed("/p/Проекты й"), true)),
    "M",
  );

  const raw = explorerGitStatuses(status(decomposed("чай.txt")), "/p", true);
  assert.equal(raw.get(gitStatusKey(decomposed("/p/чай.txt"), true)), "M");
});

test("other platforms keep the two Unicode forms apart", () => {
  const statuses = explorerGitStatuses(status("чай.txt"), "/p", false);
  assert.equal(statuses.get(gitStatusKey("/p/чай.txt", false)), "M");
  assert.equal(
    statuses.get(gitStatusKey(decomposed("/p/чай.txt"), false)),
    undefined,
  );
});
