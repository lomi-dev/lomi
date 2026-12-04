import type { GitChange } from "./api";
import type { WorkspaceBackend } from "./workspace-backend";

/** The backends refuse a Git index change with more paths. */
const MAX_PATHS = 200;

/**
 * Stages or unstages changes in groups that fit the backend limit. Unstaging a rename
 * also needs its original path, in the same group. A failed group stops the rest.
 */
export async function stageChanges(
  backend: WorkspaceBackend,
  root: string,
  changes: GitChange[],
  stage: boolean,
) {
  const groups = [new Set<string>()];
  for (const { path, originalPath } of changes) {
    const paths = !stage && originalPath ? [path, originalPath] : [path];
    if (groups.at(-1)!.size + paths.length > MAX_PATHS) groups.push(new Set());
    for (const path of paths) groups.at(-1)!.add(path);
  }
  for (const [index, group] of groups.entries()) {
    // A Host refuses the next group until its new index token is read.
    if (index && backend.remote)
      await backend.invoke("git_repositories", { root });
    await backend.invoke("git_stage", { root, paths: [...group], stage });
  }
}
