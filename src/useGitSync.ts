import { errorMessage } from "./api";
import type { GitOverview, GitStatus } from "./api";
import { syncStep, type GitAction } from "./git-model";
import type { SourceControlState } from "./source-control-state";
import { useT } from "./i18n";
import { useBackend } from "./workspace-backend";

export interface GitHandlers {
  onRefresh: () => void;
  onPull: (root: string, rebase: boolean) => Promise<void>;
  /** Runs a `git_action` that may change files, with editor writes paused. */
  onAction: (root: string, action: GitAction) => Promise<void>;
}

/** Repository operations shared by the repository view and the list of all repositories. */
export default function useGitSync(
  state: SourceControlState,
  { onRefresh, onPull, onAction }: GitHandlers,
) {
  const { t, tp } = useT();
  const backend = useBackend();
  /** Runs one operation at a time per repository; rejects on failure. */
  const run = async (
    root: string,
    action: () => Promise<unknown>,
    progress = "",
    done = "",
  ) => {
    try {
      await state.run(root, action, progress, done);
    } finally {
      onRefresh();
    }
  };
  /** Like `run`, with the failure shown in the repository's panel. */
  const perform = (...args: Parameters<typeof run>) =>
    run(...args).catch((error) =>
      state.update(args[0], { error: errorMessage(error) }),
    );
  const fetch = (root: string, remote?: string) =>
    perform(
      root,
      () => backend.invoke("git_fetch", { root, remote }),
      t("Fetching…"),
      t("Fetch complete."),
    );
  const pull = (status: GitStatus, rebase = false) =>
    perform(
      status.root,
      async () => {
        // A plain pull only fast-forwards; diverged branches need a merge.
        if (!rebase && status.ahead && status.behind) {
          await backend.invoke("git_fetch", { root: status.root });
          await onAction(status.root, {
            kind: "merge",
            reference: `refs/remotes/${status.upstream}`,
          });
        } else await onPull(status.root, rebase);
      },
      rebase ? t("Pulling with rebase…") : t("Pulling…"),
      rebase ? t("Pull with rebase complete.") : t("Pull complete."),
    );
  const push = (root: string, remote?: string, force = false) =>
    perform(
      root,
      () => backend.invoke("git_push", { root, remote, force }),
      t("Pushing…"),
      t("Push complete."),
    );
  const publish = (root: string, remote: string) =>
    perform(
      root,
      () =>
        backend.invoke("git_action", {
          root,
          action: { kind: "publishBranch", remote } satisfies GitAction,
        }),
      t("Publishing…"),
      t("Branch published."),
    );
  /** The step `syncStep` picked, worded for a button. */
  const describe = (status: GitStatus, overview?: GitOverview) => {
    const { ahead = 0, behind = 0, upstream } = status;
    switch (syncStep(status, overview)) {
      case "addRemote":
        return {
          step: "addRemote" as const,
          label: t("Connect to a remote"),
          title: t(
            "Add the address of a repository on GitHub or another server",
          ),
        };
      case "publish":
        return {
          step: "publish" as const,
          label: t("Publish branch"),
          title: t("This branch exists only on this computer"),
        };
      case "pull":
        return {
          step: "pull" as const,
          label: tp(behind, "Pull {count} commit", "Pull {count} commits"),
          title: ahead
            ? t("Downloads new commits and merges them with yours")
            : t("Downloads new commits and updates your files."),
        };
      case "push":
        return {
          step: "push" as const,
          label: tp(ahead, "Push {count} commit", "Push {count} commits"),
          title: t("Sends your commits to {remote}", {
            remote: upstream ?? "",
          }),
        };
      default:
        return {
          step: "fetch" as const,
          label: t("Fetch"),
          title: t("Checks the remote for new commits."),
        };
    }
  };
  return { run, perform, fetch, pull, push, publish, describe };
}
export type GitSync = ReturnType<typeof useGitSync>;
