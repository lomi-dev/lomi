import assert from "node:assert/strict";
import test from "node:test";
import { stageChanges } from "./git-stage.ts";
import type { GitChange } from "./api.ts";
import type { WorkspaceBackend } from "./workspace-backend.tsx";

const files = (count: number, renamed = false): GitChange[] =>
  Array.from({ length: count }, (_, i) => ({
    path: `new${i}`,
    originalPath: renamed ? `old${i}` : null,
    index: renamed ? "R" : "?",
    worktree: renamed ? " " : "?",
  }));

async function calls(
  changes: GitChange[],
  stage: boolean,
  options: { remote?: boolean; failAt?: number } = {},
) {
  const log: string[] = [];
  const groups: string[][] = [];
  const backend = {
    remote: options.remote,
    async invoke(command: string, args: { paths: string[]; stage: boolean }) {
      log.push(command);
      if (command !== "git_stage") return;
      assert.equal(args.stage, stage);
      groups.push(args.paths);
      if (groups.length === options.failAt) throw new Error("locked");
    },
  } as unknown as WorkspaceBackend;
  let error = "";
  await stageChanges(backend, "/repo", changes, stage).catch((reason) => {
    error = reason.message;
  });
  return { log, groups, error };
}

test("stages and unstages every file in groups of at most 200 paths", async () => {
  for (const stage of [true, false])
    for (const [count, sizes] of [
      [1, [1]],
      [200, [200]],
      [201, [200, 1]],
      [450, [200, 200, 50]],
    ] as const) {
      const { groups } = await calls(files(count), stage);
      assert.deepEqual(
        groups.map((group) => group.length),
        sizes,
      );
      assert.deepEqual(
        groups.flat(),
        files(count).map((file) => file.path),
      );
    }
});

test("keeps both paths of an unstaged rename in one group", async () => {
  // The single file makes the group odd, so a rename meets the limit at its middle.
  const changes = [{ ...files(1)[0], path: "first" }, ...files(150, true)];
  const { groups } = await calls(changes, false);
  assert.equal(groups.length, 2);
  for (const group of groups) assert.ok(group.length <= 200);
  for (const { path, originalPath } of changes.slice(1))
    assert.ok(
      groups.some(
        (group) => group.includes(path) && group.includes(originalPath!),
      ),
    );
  const staged = await calls(files(150, true), true);
  assert.deepEqual(staged.groups, [files(150).map((file) => file.path)]);
});

test("stops at a failed group and reports its error", async () => {
  const { groups, error } = await calls(files(450), true, { failAt: 2 });
  assert.equal(groups.length, 2);
  assert.equal(error, "locked");
});

test("reads the new repository state between groups on a Host", async () => {
  const { log } = await calls(files(450), true, { remote: true });
  assert.deepEqual(log, [
    "git_stage",
    "git_repositories",
    "git_stage",
    "git_repositories",
    "git_stage",
  ]);
});
