import assert from "node:assert/strict";
import test from "node:test";
import type { GitOverview, GitStatus } from "./api.ts";
import {
  gitErrorHint,
  splitChanges,
  splitRemoteBranch,
  stashName,
  syncStep,
} from "./git-model.ts";

const status = (patch: Partial<GitStatus> = {}): GitStatus => ({
  root: "/r",
  branch: "main",
  changes: [],
  detached: false,
  upstream: "origin/main",
  ahead: 0,
  behind: 0,
  ...patch,
});
const overview = (patch: Partial<GitOverview> = {}): GitOverview => ({
  head: "a".repeat(40),
  headMessage: "",
  headParents: [],
  branches: [],
  remoteBranches: [],
  tags: [],
  stashes: [],
  remotes: [{ name: "origin", url: "" }],
  limited: false,
  ...patch,
});

test("the sync step pulls before it pushes and publishes new branches", () => {
  assert.equal(syncStep(status(), overview()), "fetch");
  assert.equal(syncStep(status({ ahead: 2 }), overview()), "push");
  assert.equal(syncStep(status({ ahead: 2, behind: 1 }), overview()), "pull");
  assert.equal(syncStep(status({ upstream: null }), overview()), "publish");
  assert.equal(syncStep(status({ detached: true, upstream: null })), "fetch");
  assert.equal(syncStep(status(), overview({ remotes: [] })), "addRemote");
  // Nothing to publish before the first commit; a Host reports no tracking data.
  assert.equal(
    syncStep(status({ upstream: null }), overview({ head: null })),
    "fetch",
  );
  assert.equal(syncStep(status({ upstream: undefined })), "fetch");
});

test("conflicts leave the staged and unstaged groups", () => {
  const change = (path: string, codes: string) => ({
    path,
    originalPath: null,
    index: codes[0],
    worktree: codes[1],
  });
  const groups = splitChanges([
    change("both", "UU"),
    change("added-twice", "AA"),
    change("gone-twice", "DD"),
    change("kept", "UD"),
    change("partly", "MM"),
    change("staged", "A "),
    change("deleted", " D"),
    change("new", "??"),
  ]);
  const names = (list: { path: string }[]) => list.map(({ path }) => path);
  assert.deepEqual(names(groups.conflicts), [
    "both",
    "added-twice",
    "gone-twice",
    "kept",
  ]);
  assert.deepEqual(names(groups.staged), ["partly", "staged"]);
  assert.deepEqual(names(groups.unstaged), ["partly", "deleted", "new"]);
});

test("remote branches split at the configured remote, not the first slash", () => {
  const remotes = ["team", "team/fork"].map((name) => ({ name, url: "" }));
  assert.deepEqual(splitRemoteBranch("team/fork/a/b", overview({ remotes })), {
    remote: "team/fork",
    name: "a/b",
  });
  assert.equal(splitRemoteBranch("other/a", overview({ remotes })), undefined);
});

test("common Git failures get advice and unknown ones do not", () => {
  assert.match(
    gitErrorHint(
      "! [rejected] main -> main (fetch first)\nerror: failed to push",
    ),
    /Fetch and pull first/,
  );
  assert.match(
    gitErrorHint(
      "! [remote rejected] main -> main (protected branch hook declined)",
    ),
    /protected/,
  );
  assert.match(
    gitErrorHint(
      "error: Your local changes to the following files would be overwritten by checkout",
    ),
    /Commit or stash/,
  );
  assert.equal(gitErrorHint("fatal: bad object"), "");
});

test("stash names drop the prefix Git adds", () => {
  assert.deepEqual(stashName("On feat/a: Try: a darker look"), {
    name: "Try: a darker look",
    branch: "feat/a",
  });
  assert.deepEqual(stashName("WIP on main: 1a2b3c4 fix: x"), {
    name: "Unnamed changes",
    branch: "main",
  });
  assert.deepEqual(stashName("custom"), { name: "custom", branch: "" });
});
