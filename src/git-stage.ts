import type { GitChange } from "./api";
import type { WorkspaceBackend } from "./workspace-backend";

/** Stages or unstages changes. Unstaging a rename also needs its original path. */
export function stageChanges(
  backend: WorkspaceBackend,
  root: string,
  changes: GitChange[],
  stage: boolean,
): Promise<void> {
  const paths = new Set(
    changes.flatMap((change) =>
      !stage && change.originalPath
        ? [change.path, change.originalPath]
        : [change.path],
    ),
  );
  return backend.invoke("git_stage", { root, paths: [...paths], stage });
}
