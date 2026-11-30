import assert from "node:assert/strict";
import test from "node:test";
import {
  branchName,
  commitFiles,
  commitSummary,
  decodePathId,
  EntryIndex,
  fileEntries,
  gitStatus,
  patchText,
  pickRemote,
  pickSelector,
  remoteRoot,
  repositoryRoot,
  type HostDiffFile,
  type HostEntry,
  type HostRepository,
  type HostStatusEntry,
} from "./remote-backend-model.ts";

const entry = (
  displayName: string,
  kind: HostEntry["kind"] = "file",
): HostEntry => ({
  entryId: `id-${displayName}`,
  pathId: displayName,
  displayName,
  kind,
  fileRevision: `rev-${displayName}`,
  size: "1",
});
const pathId = (path: string) =>
  Buffer.from(path).toString("base64url") as HostStatusEntry["pathId"];

test("the entry index maps paths to entry ids and forgets removed subtrees", () => {
  const index = new EntryIndex("workspace");
  assert.equal(index.entryId(""), "workspace");
  index.setListing("", [entry("src", "directory"), entry("README.md")]);
  index.setListing("src", [entry("main.ts"), entry("lib", "directory")]);
  index.setListing("src/lib", [entry("a.ts")]);
  assert.equal(index.entryId("src/main.ts"), "id-main.ts");
  assert.equal(index.entryId("src/lib/a.ts"), "id-a.ts");

  index.setListing("src", [entry("main.ts")]);
  assert.equal(index.entryId("src/lib"), undefined);
  assert.equal(index.entryId("src/lib/a.ts"), undefined);
  assert.equal(index.entryId("src/main.ts"), "id-main.ts");

  index.setListing("", [entry("README.md")]);
  assert.equal(index.entryId("src/main.ts"), undefined);
  assert.equal(index.entryId("README.md"), "id-README.md");
});

test("listings become local entries: folders first, by name, without .git", () => {
  const entries = fileEntries("/demo", "src", [
    entry("b.ts"),
    entry(".git", "directory"),
    entry("A.ts"),
    entry("lib", "directory"),
    entry("link", "symlink"),
  ]);
  assert.deepEqual(
    entries.map((entry) => entry.relativePath),
    ["src/lib", "src/A.ts", "src/b.ts", "src/link"],
  );
  assert.deepEqual(entries[0], {
    name: "lib",
    relativePath: "src/lib",
    path: "/demo/src/lib",
    isDirectory: true,
    isSymlink: false,
  });
  assert.equal(entries[3].isSymlink, true);
  assert.equal(remoteRoot("a/b"), "/a_b");
});

test("Git status entries map to local status codes and paths", () => {
  assert.equal(decodePathId(pathId("dir/żółw.txt")), "dir/żółw.txt");
  const status = gitStatus("/demo", "main", [
    {
      entryId: "e1",
      pathId: pathId("src/a.ts"),
      displayName: "src/a.ts",
      fileRevision: "r",
      index: "modified",
      worktree: "unchanged",
    },
    {
      entryId: "e2",
      pathId: pathId("new.txt"),
      displayName: "new.txt",
      fileRevision: "r",
      index: "untracked",
      worktree: "untracked",
    },
  ] as HostStatusEntry[]);
  assert.deepEqual(status, {
    root: "/demo",
    branch: "main",
    changes: [
      { path: "src/a.ts", originalPath: null, index: "M", worktree: " " },
      { path: "new.txt", originalPath: null, index: "?", worktree: "?" },
    ],
  });
});

const repository = {
  repositoryId: "repo",
  displayName: "Repository",
  remotes: [
    {
      remoteId: "up",
      displayName: "upstream",
      refs: [],
      refsStateToken: "t1",
      selectors: [],
    },
    {
      remoteId: "o",
      displayName: "origin",
      refs: [],
      refsStateToken: "t2",
      selectors: [
        {
          refId: "head",
          kind: "head",
          displayName: "Remote HEAD",
          fetch: true,
          pull: false,
          push: false,
        },
        {
          refId: "fetch",
          kind: "fetch",
          displayName: "Fetch main → origin/main",
          fetch: true,
          pull: true,
          push: false,
        },
        {
          refId: "push",
          kind: "push",
          displayName: "Push main → origin/main",
          fetch: false,
          pull: false,
          push: true,
        },
      ],
    },
  ],
} as unknown as HostRepository;

test("repositories, branches, remotes and references", () => {
  assert.equal(repositoryRoot("/demo", repository), "/demo");
  assert.equal(
    repositoryRoot("/demo", { ...repository, displayName: "nested" }),
    "/demo/nested",
  );
  assert.equal(branchName(repository), "main");
  assert.equal(branchName({ ...repository, remotes: [] }), "");
  const origin = pickRemote(repository.remotes)!;
  assert.equal(origin.remoteId, "o");
  assert.equal(pickRemote(repository.remotes, "upstream")?.remoteId, "up");
  assert.equal(pickRemote(repository.remotes, "missing"), undefined);
  assert.equal(pickSelector(origin, "fetch")?.refId, "fetch");
  assert.equal(pickSelector(origin, "pull")?.refId, "fetch");
  assert.equal(pickSelector(origin, "push")?.refId, "push");
  assert.equal(pickSelector(repository.remotes[0], "push"), undefined);
});

test("diffs and commits map to the local patch and commit shapes", () => {
  const file = {
    entryId: "e",
    displayName: "src/a.ts",
    binary: false,
    truncated: false,
    hunks: [
      {
        oldStart: "3",
        newStart: "3",
        lines: [
          { kind: "context", text: "a" },
          { kind: "removed", text: "b" },
          { kind: "added", text: "c" },
          { kind: "added", text: "d" },
        ],
      },
    ],
  } as HostDiffFile;
  assert.equal(patchText([file]), "@@ -3,2 +3,3 @@\n a\n-b\n+c\n+d");
  const added = {
    ...file,
    displayName: "new.txt",
    hunks: [
      { oldStart: "0", newStart: "1", lines: [{ kind: "added", text: "x" }] },
    ],
  } as HostDiffFile;
  assert.deepEqual(commitFiles([file, added, { ...file, binary: true }]), [
    {
      path: "src/a.ts",
      originalPath: null,
      status: "M",
      additions: 2,
      deletions: 1,
    },
    {
      path: "new.txt",
      originalPath: null,
      status: "A",
      additions: 1,
      deletions: 0,
    },
    {
      path: "src/a.ts",
      originalPath: null,
      status: "M",
      additions: null,
      deletions: null,
    },
  ]);
  assert.deepEqual(
    commitSummary({
      objectId: "0123456789abcdef",
      subject: "Init",
      author: "Ada",
      timestampSeconds: "0",
    }),
    {
      id: "0123456789abcdef",
      shortId: "0123456",
      subject: "Init",
      authorName: "Ada",
      authoredAt: "1970-01-01T00:00:00.000Z",
    },
  );
});
