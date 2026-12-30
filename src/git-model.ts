import type { GitChange, GitOverview, GitStatus } from "./api";
import { currentLocale, t } from "./i18n.ts";
import { notificationRelativeTime } from "./notifications.ts";

/** Arguments of the native `git_action` command. */
export type GitAction =
  | { kind: "switchBranch"; name: string }
  | { kind: "trackBranch"; remote: string; name: string }
  | { kind: "createBranch"; name: string; from: string | null; switch: boolean }
  | { kind: "renameBranch"; from: string; to: string }
  | { kind: "deleteBranch"; name: string; force: boolean }
  | { kind: "deleteRemoteBranch"; remote: string; name: string }
  | { kind: "publishBranch"; remote: string }
  | { kind: "merge" | "rebase"; reference: string }
  | { kind: "continueOperation" | "abortOperation" | "skipOperation" }
  | { kind: "resolveConflict"; path: string; side: "ours" | "theirs" }
  | { kind: "amendCommit"; id: string; message: string }
  | { kind: "undoCommit" | "revertCommit" | "cherryPick"; id: string }
  | { kind: "checkoutCommit"; id: string }
  | {
      kind: "reset";
      branch: string;
      id: string;
      mode: "soft" | "mixed" | "hard";
    }
  | { kind: "stashSave"; message: string | null; includeUntracked: boolean }
  | { kind: "stashApply" | "stashPop" | "stashDrop"; index: number; id: string }
  | { kind: "createTag"; name: string; message: string | null; id: string }
  | { kind: "deleteTag"; name: string }
  | { kind: "pushTag"; remote: string; name: string }
  | { kind: "addRemote" | "setRemoteUrl"; name: string; url: string }
  | { kind: "removeRemote"; name: string };

export type SyncStep = "fetch" | "pull" | "push" | "publish" | "addRemote";

/** The one step that brings this branch and its remote closer together. */
export function syncStep(status: GitStatus, overview?: GitOverview): SyncStep {
  if (status.upstream === undefined) return "fetch";
  if (overview && !overview.remotes.length) return "addRemote";
  if (status.detached || (overview && !overview.head)) return "fetch";
  if (!status.upstream) return "publish";
  if (status.behind) return "pull";
  return status.ahead ? "push" : "fetch";
}

const isConflict = ({ index, worktree }: GitChange) =>
  index === "U" ||
  worktree === "U" ||
  (index === worktree && ["A", "D"].includes(index));

export const isStaged = ({ index }: GitChange) =>
  ![" ", "?", "!"].includes(index);
export const isUnstaged = ({ worktree }: GitChange) =>
  ![" ", "!"].includes(worktree);

export function splitChanges(changes: GitChange[]) {
  const files = new Map<string, GitChange>();
  // Git lists a path twice when it left the index but its file stayed on disk.
  for (const change of changes) {
    const other = files.get(change.path);
    files.set(
      change.path,
      other ? { ...other, worktree: change.worktree } : change,
    );
  }
  // Git moves a new file up once it is staged; a ticked row must stay put.
  const all = [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
  const rest = all.filter((change) => !isConflict(change));
  return {
    conflicts: all.filter(isConflict),
    files: rest,
    staged: rest.filter(isStaged),
    unstaged: rest.filter(isUnstaged),
  };
}

/** The native command only discards new files and edits of tracked ones. */
export const canDiscard = ({ index, worktree, path }: GitChange) =>
  // Git reports an untracked nested repository as `folder/`, history included.
  !path.endsWith("/") && (index === "?" || ["M", "D", "T"].includes(worktree));

/** Whether the last commit can be taken back without touching shared history. */
export const canUndoCommit = (status: GitStatus, overview?: GitOverview) =>
  overview?.headParents.length === 1 &&
  !status.operation &&
  !status.detached &&
  (!status.upstream || !!status.ahead) &&
  ![...overview.branches, ...overview.remoteBranches, ...overview.tags].some(
    (ref) => ref.id === overview.head && !("current" in ref && ref.current),
  );

/** Splits `origin/feature/x` at the longest configured remote name. */
export function splitRemoteBranch(name: string, overview: GitOverview) {
  const remote = overview.remotes
    .map((remote) => remote.name)
    .filter((remote) => name.startsWith(`${remote}/`))
    .sort((a, b) => b.length - a.length)[0];
  return remote && { remote, name: name.slice(remote.length + 1) };
}

export const conflictError = (message: string) =>
  message.startsWith("Conflicts need to be resolved");

/** Plain advice for the Git failures people meet most; empty when unknown. */
export function gitErrorHint(message: string) {
  if (conflictError(message))
    return t(
      "Some files have conflicts. Choose a version for each of them below.",
    );
  if (/\[rejected\]|\[remote rejected\]|stale info/.test(message))
    return /protected|hook declined/.test(message)
      ? t(
          "The remote refused this push. The branch may be protected; push to another branch instead.",
        )
      : t(
          "The remote has commits you do not have yet. Fetch and pull first, then push again.",
        );
  if (/fast-forward/.test(message))
    return t(
      "This branch and the remote both have new commits. Pull again to merge them.",
    );
  if (/would be overwritten|contains modified|local changes/i.test(message))
    return t(
      "You have changes that would be overwritten. Commit or stash them first, then try again.",
    );
  if (
    /Authentication failed|could not read (Username|Password)|Permission denied|terminal prompts disabled/.test(
      message,
    )
  )
    return t(
      "Git could not sign in to the remote. Sign in from a terminal, then try again.",
    );
  if (
    /Could not resolve host|unable to access|Could not read from/.test(message)
  )
    return t("The remote could not be reached. Check your connection.");
  if (/not fully merged/.test(message))
    return t(
      "This branch has commits that are not merged anywhere else. Delete it only if you do not need them.",
    );
  if (/tell me who you are|empty ident/.test(message))
    return t(
      "Git does not know who you are yet. Set user.name and user.email in a terminal, then commit again.",
    );
  return "";
}

/** Splits Git's `On main: text` and `WIP on main: 1a2b3c4 subject`. */
export function stashName(message: string) {
  const [, wip, branch, text] =
    /^(WIP on|On) ([^:]+): (.*)$/s.exec(message) ?? [];
  return {
    name: wip === "WIP on" ? t("Unnamed changes") : text || message,
    branch: branch ?? "",
  };
}

/** Age of a commit; a date once counting days stops being helpful. */
export function commitTime(iso: string) {
  const time = Date.parse(iso);
  return Date.now() - time > 30 * 86_400_000
    ? new Date(time).toLocaleDateString(currentLocale())
    : notificationRelativeTime(time);
}

/** Status letter shown for a file and the word that explains it. */
export function changeLabel(code: string) {
  switch (code) {
    case "?":
    case "A":
      return { letter: "N", name: t("New file") };
    case "D":
      return { letter: "D", name: t("Deleted") };
    case "R":
      return { letter: "R", name: t("Renamed") };
    case "C":
      return { letter: "C", name: t("Copied") };
    case "U":
      return { letter: "!", name: t("Conflict") };
    default:
      return { letter: "M", name: t("Modified") };
  }
}
