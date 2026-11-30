// Pure mappings between a Host's `files.*`/`git.*` results and the shapes the local
// Explorer and Source Control views read (see remote-backend.ts).
import type {
  FileEntry,
  GitCommitFile,
  GitCommitSummary,
  GitStatus,
} from "./api.ts";
import type { RpcResponseContract } from "@lomi/remote-contracts";

type Result = Extract<RpcResponseContract, { type: "result" }>["result"];
type Params<M extends Result["method"]> = Extract<
  Result,
  { method: M }
>["params"];
export type HostEntry = Params<"files.list">["entries"][number];
export type HostRepository = Params<"git.repositories">["repositories"][number];
export type HostRemote = HostRepository["remotes"][number];
export type HostStatusEntry = Params<"git.status">["entries"][number];
export type HostDiffFile = Params<"git.diff">["files"][number];
export type HostCommit = Params<"git.log">["commits"][number];

/** The root path a remote workspace has in the views: never a path on this machine. */
export const remoteRoot = (name: string) =>
  `/${name.replace(/[\\/]/g, "_") || "workspace"}`;

const join = (parent: string, name: string) =>
  parent ? `${parent}/${name}` : name;

const byName = (a: string, b: string) => {
  const [left, right] = [a.toLowerCase(), b.toLowerCase()];
  return left < right ? -1 : left > right ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

/**
 * Workspace-relative paths of the entries seen in listings, so path-based view calls
 * reach the Host's entry ids. The workspace root ("") is the workspace id.
 */
export class EntryIndex {
  private readonly entries = new Map<string, HostEntry>();
  private readonly rootEntryId: string;
  constructor(rootEntryId: string) {
    this.rootEntryId = rootEntryId;
  }

  get(relative: string) {
    return this.entries.get(relative);
  }
  entryId(relative: string) {
    return relative ? this.entries.get(relative)?.entryId : this.rootEntryId;
  }
  /** Records a full listing of `parent`; entries gone from it are forgotten with their subtrees. */
  setListing(parent: string, listed: HostEntry[]) {
    const names = new Set(listed.map((entry) => entry.displayName));
    for (const path of [...this.entries.keys()]) {
      const rest = parent ? path.slice(parent.length + 1) : path;
      const inside = !parent || path.startsWith(`${parent}/`);
      if (inside && !names.has(rest.split("/")[0])) this.entries.delete(path);
    }
    for (const entry of listed)
      this.entries.set(join(parent, entry.displayName), entry);
  }
}

/** One listing as `list_directory` returns it: folders first, then by name; no `.git`. */
export function fileEntries(
  root: string,
  parent: string,
  listed: HostEntry[],
): FileEntry[] {
  return listed
    .filter((entry) => entry.displayName !== ".git")
    .map((entry) => {
      const relativePath = join(parent, entry.displayName);
      return {
        name: entry.displayName,
        relativePath,
        path: `${root}/${relativePath}`,
        isDirectory: entry.kind === "directory",
        isSymlink: entry.kind === "symlink",
      };
    })
    .sort(
      (a, b) =>
        Number(b.isDirectory) - Number(a.isDirectory) || byName(a.name, b.name),
    );
}

const CODES: Record<HostStatusEntry["index"], string> = {
  unchanged: " ",
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  copied: "C",
  unmerged: "U",
  untracked: "?",
};

/** `pathId` is the base64url (unpadded) repository-relative path. */
export function decodePathId(pathId: string) {
  const base64 = pathId.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return new TextDecoder().decode(
    Uint8Array.from(binary, (char) => char.charCodeAt(0)),
  );
}

/**
 * The Host names a repository by its folder's last component, and the workspace root
 * repository "Repository".
 * shortcut: a nested repository is assumed to be a top-level folder of that name; the
 * protocol carries no repository path. Upgrade when `git.repositories` reports one.
 */
export const repositoryRoot = (root: string, repository: HostRepository) =>
  repository.displayName === "Repository"
    ? root
    : `${root}/${repository.displayName}`;

/** The checked-out branch, as far as a remote's push selector names it. */
export function branchName(repository: HostRepository) {
  for (const remote of repository.remotes)
    for (const selector of remote.selectors ?? []) {
      const match =
        selector.kind === "push" && /^Push (\S+) → /.exec(selector.displayName);
      if (match) return match[1];
    }
  return "";
}

export function gitStatus(
  root: string,
  branch: string,
  entries: HostStatusEntry[],
): GitStatus {
  return {
    root,
    branch,
    changes: entries.map((entry) => ({
      path: decodePathId(entry.pathId),
      originalPath: null,
      index: CODES[entry.index],
      worktree: CODES[entry.worktree],
    })),
  };
}

/** A unified-diff text of one file the local `Patch` view parses. */
export function patchText(files: HostDiffFile[]) {
  return files
    .flatMap((file) =>
      file.hunks.flatMap((hunk) => {
        const old = hunk.lines.filter((line) => line.kind !== "added").length;
        const added = hunk.lines.filter(
          (line) => line.kind !== "removed",
        ).length;
        return [
          `@@ -${hunk.oldStart},${old} +${hunk.newStart},${added} @@`,
          ...hunk.lines.map(
            (line) =>
              `${line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "}${line.text}`,
          ),
        ];
      }),
    )
    .join("\n");
}

export function commitSummary(commit: HostCommit): GitCommitSummary {
  return {
    id: commit.objectId,
    shortId: commit.objectId.slice(0, 7),
    subject: commit.subject,
    authorName: commit.author,
    authoredAt: new Date(Number(commit.timestampSeconds) * 1000).toISOString(),
  };
}

export function commitFiles(files: HostDiffFile[]): GitCommitFile[] {
  return files.map((file) => {
    const lines = file.hunks.flatMap((hunk) => hunk.lines);
    const additions = lines.filter((line) => line.kind === "added").length;
    const deletions = lines.filter((line) => line.kind === "removed").length;
    const [first] = file.hunks;
    return {
      path: file.displayName,
      originalPath: null,
      status:
        first && first.oldStart === "0" && !deletions
          ? "A"
          : first && first.newStart === "0" && !additions
            ? "D"
            : "M",
      additions: file.binary ? null : additions,
      deletions: file.binary ? null : deletions,
    };
  });
}

/** The remote named `name`, else `origin`, else the first one. */
export const pickRemote = (remotes: HostRemote[], name?: string) =>
  name
    ? remotes.find((remote) => remote.displayName === name)
    : (remotes.find((remote) => remote.displayName === "origin") ?? remotes[0]);

/** The reference an action uses: a configured refspec before the remote HEAD. */
export const pickSelector = (
  remote: HostRemote,
  action: "fetch" | "pull" | "push",
) =>
  (remote.selectors ?? [])
    .filter((selector) => selector[action])
    .sort((a, b) => Number(a.kind === "head") - Number(b.kind === "head"))[0];
