import { useEffect, useId, useState } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronsUpDown,
  CircleAlert,
  CloudUpload,
  GitBranch,
  GitMerge,
  Link,
  RefreshCw,
  X,
} from "./icons";
import { errorMessage } from "./api";
import type {
  GitChange,
  GitCommitSummary,
  GitOverview,
  GitStatus,
} from "./api";
import GitBranches from "./GitBranches";
import GitChanges from "./GitChanges";
import GitDialog, { type GitPrompt } from "./GitDialog";
import GitHistory from "./GitHistory";
import {
  conflictError,
  gitErrorHint,
  splitChanges,
  type GitAction,
} from "./git-model";
import type { SourceControlState } from "./source-control-state";
import type { ContextAction } from "./ContextMenu";
import useGitMenu from "./useGitMenu";
import useGitSync, { type GitHandlers } from "./useGitSync";
import { IconButton } from "./ui";
import { msg, useT } from "./i18n";
import { compactMenu, useBackend } from "./workspace-backend";

const pages = [
  { id: "changes", label: msg("Changes") },
  { id: "history", label: msg("History") },
  { id: "branches", label: msg("Branches") },
] as const;
type Page = (typeof pages)[number]["id"];
const stepIcons = {
  fetch: RefreshCw,
  pull: ArrowDown,
  push: ArrowUp,
  publish: CloudUpload,
  addRemote: Link,
};

/** Branches, tags, stashes and remotes, reloaded when the polled status moves. */
function useOverview(status: GitStatus, state: SourceControlState) {
  const backend = useBackend();
  const [overview, setOverview] = useState<GitOverview>();
  const managed = backend.supports("gitManage");
  const { root, branch, upstream, ahead, behind, operation, changes } = status;
  // A commit made in a terminal shows up as a change of one of these.
  const signature = [
    state.repository(root).historyRevision,
    branch,
    upstream,
    ahead,
    behind,
    operation,
    changes.length,
  ].join("\n");
  useEffect(() => {
    if (!managed) return;
    let current = true;
    backend
      .invoke<GitOverview>("git_overview", { root })
      .then((next) => {
        if (current) setOverview(next);
      })
      .catch((error) => {
        // The failure of the user's own action matters more.
        if (current && !state.repository(root).error)
          state.update(root, { error: errorMessage(error) });
      });
    return () => {
      current = false;
    };
  }, [backend, managed, root, state, signature]);
  return overview;
}

export default function GitRepository({
  status,
  state,
  onDiff,
  onOpenCommit,
  onOpenFile,
  onDiscard,
  onError,
  ...handlers
}: GitHandlers & {
  status: GitStatus;
  state: SourceControlState;
  onDiff: (path: string, staged: boolean) => void;
  onOpenCommit: (commit: GitCommitSummary) => void;
  onOpenFile: (path: string) => void;
  onDiscard: (change: GitChange) => Promise<void>;
  onError: (message: string) => void;
}) {
  const { t, tp } = useT();
  const backend = useBackend();
  const id = useId();
  const { root } = status;
  const { busy, remoteStatus, error, historyRevision } = state.repository(root);
  const overview = useOverview(status, state);
  const sync = useGitSync(state, handlers);
  const menu = useGitMenu();
  const [prompt, setPrompt] = useState<GitPrompt>();
  const [page, setPage] = useState<Page>("changes");
  const [allBranches, setAllBranches] = useState(false);
  const managed = backend.supports("gitManage");
  const shownPages = managed ? pages : pages.slice(0, 2);
  const { conflicts } = splitChanges(status.changes);

  const send = (action: GitAction) => () =>
    // These only talk to the remote, so editors keep saving meanwhile.
    ["deleteRemoteBranch", "pushTag"].includes(action.kind)
      ? backend.invoke("git_action", { root, action })
      : handlers.onAction(root, action);
  const act = (action: GitAction, done = "") =>
    sync.run(root, send(action), t("Working…"), done);
  const perform = (action: GitAction, done = "") =>
    void sync.perform(root, send(action), t("Working…"), done);
  const openPage = (next: Page) => {
    setPage(next);
    requestAnimationFrame(() =>
      document.getElementById(`${id}-page-${next}`)?.focus(),
    );
  };
  const newBranch = (from?: { id: string; label: string }) =>
    setPrompt({
      title: t("New branch"),
      text: from
        ? t("The branch starts at {name}.", { name: from.label })
        : t(
            "A branch lets you work on a change without touching {branch}. Your uncommitted changes come along.",
            { branch: status.branch },
          ),
      fields: [
        { label: t("Branch name"), placeholder: "my-feature", name: true },
      ],
      check: { label: t("Switch to the new branch"), value: true },
      submit: t("Create branch"),
      run: ({ fields, checked }) =>
        act({
          kind: "createBranch",
          name: fields[0],
          from: from?.id ?? null,
          switch: checked,
        }),
    });
  const newTag = (at?: { id: string; label: string }) =>
    setPrompt({
      title: t("New tag"),
      text: at
        ? t("The tag marks {name}.", { name: at.label })
        : t("The tag marks the latest commit, for example a release."),
      fields: [
        { label: t("Tag name"), placeholder: "v1.0.0", name: true },
        { label: t("Description (optional)"), optional: true },
      ],
      submit: t("Create tag"),
      run: ({ fields }) =>
        act({
          kind: "createTag",
          name: fields[0],
          message: fields[1] || null,
          id: at?.id ?? overview!.head!,
        }),
    });
  const addRemote = () =>
    setPrompt({
      title: t("Add remote"),
      text: t(
        "Paste the address of an empty repository from GitHub, GitLab or another server.",
      ),
      fields: [
        {
          label: t("Repository URL"),
          placeholder: "https://github.com/owner/repo.git",
        },
        {
          label: t("Name"),
          placeholder: "origin",
          optional: !overview?.remotes.length,
          name: true,
        },
      ],
      submit: t("Add remote"),
      run: ({ fields }) =>
        act({ kind: "addRemote", url: fields[0], name: fields[1] || "origin" }),
    });
  const publish = () =>
    void sync.publish(
      root,
      overview!.remotes.find(({ name }) => name === "origin")?.name ??
        overview!.remotes[0].name,
    );
  const forcePush = () =>
    setPrompt({
      title: t("Force push"),
      tone: "danger",
      text: t(
        "Replace the remote branch history with your local commits? The push is rejected if the remote branch changed since your last fetch.",
      ),
      submit: t("Force Push"),
      run: async () => void sync.push(root, undefined, true),
    });
  const undoCommit = () =>
    setPrompt({
      title: t("Undo last commit"),
      text: t(
        "Take back “{subject}”? Its changes stay in your files, ready to commit again.",
        { subject: overview!.headMessage!.split("\n")[0] },
      ),
      submit: t("Undo commit"),
      run: () => act({ kind: "undoCommit", id: overview!.head! }),
    });
  const step = sync.describe(status, overview);
  const StepIcon = stepIcons[step.step];
  const runStep = () => {
    switch (step.step) {
      case "addRemote":
        return addRemote();
      case "publish":
        return publish();
      case "pull":
        return void sync.pull(status);
      case "push":
        return void sync.push(root);
      default:
        return void sync.fetch(root);
    }
  };
  const syncActions = (trigger: HTMLButtonElement) => {
    const choose = (label: string, run: (remote: string) => void) =>
      void sync.perform(root, async () => {
        const remotes = await backend.invoke<string[]>("git_remotes", { root });
        if (!remotes.length)
          throw new Error(
            t(
              "No Git remote is configured. Add a remote in a terminal, then try again.",
            ),
          );
        menu.show(
          trigger,
          label,
          remotes.map((remote) => ({ label: remote, run: () => run(remote) })),
        );
      });
    return compactMenu<ContextAction>([
      {
        label: t("Fetch"),
        description: t("Checks the remote for new commits."),
        run: () => void sync.fetch(root),
      },
      {
        label: t("Pull"),
        description: t("Downloads new commits and updates your files."),
        run: () => void sync.pull(status),
      },
      backend.supports("gitPullRebase") && {
        label: t("Pull (Rebase)"),
        description: t("Puts your commits on top of the downloaded ones."),
        run: () => void sync.pull(status, true),
      },
      {
        label: t("Push"),
        description: t("Sends your commits to the remote."),
        run: () => (step.step === "publish" ? publish() : void sync.push(root)),
      },
      null,
      {
        label: `${t("Fetch from")}…`,
        run: () =>
          choose(t("Fetch from"), (remote) => void sync.fetch(root, remote)),
      },
      {
        label: `${t("Push to")}…`,
        run: () =>
          choose(t("Push to"), (remote) => void sync.push(root, remote)),
      },
      null,
      backend.supports("gitForcePush") && {
        label: t("Force push"),
        description: t("Replaces the remote history with yours."),
        danger: true,
        run: forcePush,
      },
    ]);
  };
  const commitActions = (commit: GitCommitSummary) => {
    const at = { id: commit.id, label: commit.shortId };
    const branch = status.branch;
    const isHead = overview?.head === commit.id;
    return compactMenu<ContextAction>([
      { label: t("Open commit"), run: () => onOpenCommit(commit) },
      { label: t("Copy commit ID"), run: () => void writeText(commit.id) },
      null,
      {
        label: t("New branch from here…"),
        disabled: busy,
        run: () => newBranch(at),
      },
      { label: t("New tag here…"), disabled: busy, run: () => newTag(at) },
      {
        label: t("Check out"),
        description: t("Shows the files as they were at this point."),
        disabled: busy || (isHead && status.detached),
        run: () =>
          perform(
            { kind: "checkoutCommit", id: commit.id },
            t("Switched to {name}.", { name: commit.shortId }),
          ),
      },
      null,
      {
        label: t("Revert commit"),
        description: t("Adds a new commit that undoes this one."),
        disabled: busy,
        run: () =>
          perform(
            { kind: "revertCommit", id: commit.id },
            t("Commit reverted."),
          ),
      },
      {
        label: t("Copy to {branch} (Cherry-pick)", { branch }),
        description: t("Adds the same change on your current branch."),
        disabled: busy || isHead,
        run: () =>
          perform({ kind: "cherryPick", id: commit.id }, t("Commit copied.")),
      },
      isHead &&
        !!overview?.headParents.length && {
          label: t("Undo last commit…"),
          description: t("Keeps its changes in your files."),
          disabled: busy,
          run: undoCommit,
        },
      null,
      !isHead && {
        label: t("Reset {branch} to here…", { branch }),
        description: t("Moves the branch back to this commit."),
        danger: true,
        disabled: busy || status.detached,
        run: () =>
          setPrompt({
            title: t("Reset {branch}", { branch }),
            tone: "danger",
            text: t(
              "{branch} will point to {commit}. Commits after it leave the branch. What should happen to their changes?",
              { branch, commit: commit.shortId },
            ),
            choices: [
              {
                value: "mixed",
                label: t("Keep the changes"),
                description: t("They stay in your files as uncommitted work."),
              },
              {
                value: "soft",
                label: t("Keep and stage the changes"),
                description: t("They are ready for one new commit."),
              },
              {
                value: "hard",
                label: t("Delete the changes"),
                description: t(
                  "Your files go back to this commit. Uncommitted work is lost too.",
                ),
              },
            ],
            submit: t("Reset branch"),
            run: ({ choice }) =>
              act({
                kind: "reset",
                branch,
                id: commit.id,
                mode: choice as "soft" | "mixed" | "hard",
              }),
          }),
      },
    ]);
  };

  const tracking =
    status.upstream === undefined
      ? ""
      : status.detached
        ? t("Not on a branch")
        : !status.upstream
          ? t("Only on this computer")
          : !status.ahead && !status.behind
            ? t("Up to date with {upstream}", { upstream: status.upstream })
            : [
                status.ahead && t("{count} to push", { count: status.ahead }),
                status.behind && t("{count} to pull", { count: status.behind }),
              ]
                .filter(Boolean)
                .join(" · ");
  const operationTitle = {
    merge: t("Merging"),
    rebase: t("Rebasing"),
    "cherry-pick": t("Copying a commit"),
    revert: t("Reverting a commit"),
  };
  const hint = error && gitErrorHint(error);
  return (
    <div className="source-repository-control">
      <div className="git-head">
        <button
          type="button"
          className="git-branch"
          title={managed ? t("Switch or create a branch") : status.branch}
          disabled={!managed}
          onClick={() => openPage("branches")}
        >
          <GitBranch size={15} aria-hidden="true" />
          <span className="git-branch-text">
            <span className="git-branch-name">{status.branch}</span>
            {tracking && <span className="git-branch-state">{tracking}</span>}
          </span>
          {managed && <ChevronsUpDown size={13} aria-hidden="true" />}
        </button>
        <div className="git-sync">
          {backend.supports("gitNetwork") && (
            <div className="git-split-button">
              <button
                type="button"
                className={`button${["pull", "push", "publish"].includes(step.step) ? " git-sync-due" : ""}`}
                title={step.title}
                disabled={busy || (step.step === "publish" && !overview)}
                onClick={runStep}
              >
                <StepIcon size={14} aria-hidden="true" />
                <span>{step.label}</span>
              </button>
              <button
                type="button"
                className="button"
                title={t("Git remote actions")}
                aria-label={t("Git remote actions")}
                aria-haspopup="menu"
                aria-expanded={menu.isOpen}
                disabled={busy}
                onClick={(event) =>
                  menu.open(
                    event,
                    t("Git remote actions"),
                    syncActions(event.currentTarget),
                  )
                }
              >
                <ChevronDown size={13} aria-hidden="true" />
              </button>
            </div>
          )}
          <IconButton
            title={t("Refresh source control")}
            disabled={busy}
            onClick={() => {
              handlers.onRefresh();
              state.update(root, { historyRevision: historyRevision + 1 });
            }}
          >
            <RefreshCw size={14} />
          </IconButton>
        </div>
      </div>
      {remoteStatus && (
        <div className="git-remote-status" role="status">
          {remoteStatus}
        </div>
      )}
      {status.operation && managed && (
        <div className="git-notice" data-tone="warning" role="status">
          <GitMerge size={15} aria-hidden="true" />
          <div>
            <strong>{operationTitle[status.operation]}</strong>
            <p>
              {conflicts.length
                ? tp(
                    conflicts.length,
                    "{count} file has a conflict. Choose a version for it below, then continue.",
                    "{count} files have conflicts. Choose a version for each below, then continue.",
                  )
                : t("No conflicts left. Continue to finish.")}
            </p>
            <div className="git-notice-actions">
              <button
                type="button"
                className="button button-primary"
                disabled={busy || conflicts.length > 0}
                onClick={() => perform({ kind: "continueOperation" })}
              >
                {t("Continue")}
              </button>
              {status.operation !== "merge" && (
                <button
                  type="button"
                  className="button"
                  title={t("Leave this commit out")}
                  disabled={busy}
                  onClick={() => perform({ kind: "skipOperation" })}
                >
                  {t("Skip")}
                </button>
              )}
              <button
                type="button"
                className="button"
                title={t("Go back to how it was before")}
                disabled={busy}
                onClick={() =>
                  setPrompt({
                    title: t("Cancel this operation?"),
                    tone: "warning",
                    text: t(
                      "Your branch goes back to how it was before. Conflicts you already resolved are lost.",
                    ),
                    submit: t("Abort"),
                    run: () => act({ kind: "abortOperation" }),
                  })
                }
              >
                {t("Abort")}
              </button>
            </div>
          </div>
        </div>
      )}
      {status.detached && !status.operation && managed && (
        <div className="git-notice" role="status">
          <CircleAlert size={15} aria-hidden="true" />
          <div>
            <strong>{t("You are viewing an older version")}</strong>
            <p>
              {t(
                "New commits here belong to no branch. Create a branch to keep them, or switch back to one.",
              )}
            </p>
            <div className="git-notice-actions">
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => newBranch()}
              >
                {t("New branch")}
              </button>
              <button
                type="button"
                className="button"
                onClick={() => openPage("branches")}
              >
                {t("Choose a branch")}
              </button>
            </div>
          </div>
        </div>
      )}
      {error && !(status.operation && conflictError(error)) && (
        <div className="git-notice" data-tone="error" role="alert">
          <CircleAlert size={15} aria-hidden="true" />
          <div>
            <strong>{hint || t("Git could not finish")}</strong>
            {hint ? (
              !conflictError(error) && (
                <details>
                  <summary>{t("Details")}</summary>
                  <pre>{error}</pre>
                </details>
              )
            ) : (
              <pre>{error}</pre>
            )}
          </div>
          <IconButton
            title={t("Dismiss")}
            onClick={() => state.update(root, { error: "" })}
          >
            <X size={13} />
          </IconButton>
        </div>
      )}
      <div
        className="source-pages"
        role="tablist"
        aria-label={t("Source control pages")}
      >
        {shownPages.map(({ id: name, label }, index) => (
          <button
            key={name}
            type="button"
            role="tab"
            id={`${id}-page-${name}`}
            aria-controls={`${id}-panel`}
            aria-selected={page === name}
            tabIndex={page === name ? 0 : -1}
            onClick={() => setPage(name)}
            onKeyDown={(event) => {
              const last = shownPages.length - 1;
              const next = {
                ArrowLeft: index ? index - 1 : last,
                ArrowRight: index < last ? index + 1 : 0,
                Home: 0,
                End: last,
              }[event.key];
              if (next === undefined) return;
              event.preventDefault();
              openPage(shownPages[next].id);
            }}
          >
            {t(label)}
            {name === "changes" && status.changes.length > 0 && (
              <span className="count-badge">{status.changes.length}</span>
            )}
          </button>
        ))}
      </div>
      <div
        className="source-page"
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-page-${page}`}
      >
        {page === "history" ? (
          (overview || !managed) && (
            <GitHistory
              key={`${historyRevision}:${overview?.head}`}
              root={root}
              overview={overview}
              allBranches={allBranches}
              onAllBranches={setAllBranches}
              actions={managed ? commitActions : undefined}
              onOpenCommit={onOpenCommit}
            />
          )
        ) : page === "branches" ? (
          overview && (
            <GitBranches
              status={status}
              overview={overview}
              busy={busy}
              act={act}
              perform={perform}
              onPrompt={setPrompt}
              onNewBranch={newBranch}
              onNewTag={newTag}
              onAddRemote={addRemote}
              onFetch={(remote) => void sync.fetch(root, remote)}
              onPublish={publish}
              onOpenCommit={(id, subject) =>
                onOpenCommit({
                  id,
                  shortId: id.slice(0, 7),
                  subject,
                  authorName: "",
                  authoredAt: "",
                })
              }
            />
          )
        ) : (
          <GitChanges
            status={status}
            overview={overview}
            state={state}
            sync={sync}
            act={act}
            perform={perform}
            onPrompt={setPrompt}
            onUndoCommit={undoCommit}
            onRefresh={handlers.onRefresh}
            onAction={handlers.onAction}
            onDiff={onDiff}
            onOpenCommit={onOpenCommit}
            onOpenFile={onOpenFile}
            onDiscard={onDiscard}
            onError={onError}
          />
        )}
      </div>
      {menu.view}
      {prompt && (
        <GitDialog prompt={prompt} onClose={() => setPrompt(undefined)} />
      )}
    </div>
  );
}
