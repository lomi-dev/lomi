import { useId, useState } from "react";
import type { InputHTMLAttributes, ReactNode } from "react";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Undo2,
} from "./icons";
import type {
  GitChange,
  GitCommitSummary,
  GitOverview,
  GitStashInfo,
  GitStatus,
} from "./api";
import type { ContextAction } from "./ContextMenu";
import { useGitFileActions } from "./GitFileActions";
import type { GitPrompt } from "./GitDialog";
import {
  canDiscard,
  canUndoCommit,
  changeLabel,
  commitTime,
  isStaged,
  isUnstaged,
  splitChanges,
  stashName,
  type GitAction,
} from "./git-model";
import ResourceIcon from "./ResourceIcon";
import type { SourceControlState } from "./source-control-state";
import useGitMenu from "./useGitMenu";
import type { GitSync } from "./useGitSync";
import { IconButton } from "./ui";
import { useT } from "./i18n";
import { compactMenu, useBackend } from "./workspace-backend";

/** A checkbox that also shows a partly staged file or list. */
function Tick({
  label,
  mixed,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; mixed: boolean }) {
  return (
    <input
      {...props}
      type="checkbox"
      aria-label={label}
      ref={(input) => {
        if (input) input.indeterminate = mixed;
      }}
    />
  );
}

/** The native command accepts this many paths at once. */
const STAGE_LIMIT = 200;

export default function GitChanges({
  status,
  overview,
  state,
  sync,
  act,
  perform,
  onPrompt,
  onUndoCommit,
  onRefresh,
  onAction,
  onDiff,
  onOpenCommit,
  onOpenFile,
  onDiscard,
  onError,
  children,
}: {
  status: GitStatus;
  overview?: GitOverview;
  state: SourceControlState;
  sync: GitSync;
  act: (action: GitAction, done?: string) => Promise<void>;
  perform: (action: GitAction, done?: string) => void;
  onPrompt: (prompt: GitPrompt) => void;
  onUndoCommit: () => void;
  onRefresh: () => void;
  onAction: (root: string, action: GitAction) => Promise<void>;
  onDiff: (path: string, staged: boolean) => void;
  onOpenCommit: (commit: GitCommitSummary) => void;
  onOpenFile: (path: string) => void;
  onDiscard: (change: GitChange) => Promise<void>;
  onError: (message: string) => void;
  /** The branch bar, shown between the files and the commit form. */
  children: ReactNode;
}) {
  const { t, tp } = useT();
  const backend = useBackend();
  const id = useId();
  const menu = useGitMenu();
  const { root } = status;
  const { busy, message } = state.repository(root);
  const canWrite = backend.supports("gitWrite");
  const managed = backend.supports("gitManage");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({
    stash: true,
  });
  const { conflicts, files, staged, unstaged } = splitChanges(status.changes);
  const discardable = files.filter(canDiscard);

  const stagePaths = async (changes: GitChange[], stage: boolean) => {
    const paths = [
      ...new Set(
        changes.flatMap((change) =>
          !stage && change.originalPath
            ? [change.path, change.originalPath]
            : [change.path],
        ),
      ),
    ];
    for (let index = 0; index < paths.length; index += STAGE_LIMIT)
      await backend.invoke("git_stage", {
        root,
        paths: paths.slice(index, index + STAGE_LIMIT),
        stage,
      });
  };
  // Shown at once; the next status, also after a failure, replaces it.
  const [clicked, setClicked] = useState<{
    status: GitStatus;
    changes: GitChange[];
    checked: boolean;
  }>();
  const stage = (changes: GitChange[], staging: boolean) => {
    setClicked({ status, changes, checked: staging });
    void sync.perform(root, () => stagePaths(changes, staging));
  };
  const tick = (change: GitChange) =>
    clicked?.status === status &&
    clicked.changes.some(({ path }) => path === change.path)
      ? { checked: clicked.checked, mixed: false }
      : {
          checked: isStaged(change) && !isUnstaged(change),
          mixed: isStaged(change) && isUnstaged(change),
        };
  const ticks = files.map(tick);
  const allTicked = ticks.every(({ checked }) => checked);
  const fileActions = useGitFileActions({
    root,
    onDiff,
    onOpenFile,
    onOpenCommit,
    onError,
    working: {
      busy,
      onStage: (change, staging) => stage([change], staging),
      onDiscard,
      onRun: (action) => state.run(root, action),
      onRefresh,
    },
  });

  // The commit button names every file it is about to include.
  const include = async () => {
    if (!staged.length) await stagePaths(unstaged, true);
  };
  const commit = (push: boolean) =>
    void sync.perform(
      root,
      async () => {
        await include();
        await backend.invoke("git_commit", { root, message });
        state.clearSubmittedMessage(root, message);
        if (push)
          await backend.invoke("git_push", {
            root,
            remote: undefined,
            force: false,
          });
      },
      t("Working…"),
      push ? t("Committed and pushed.") : t("Committed."),
    );
  const amend = () =>
    void sync.perform(
      root,
      async () => {
        await include();
        await onAction(root, {
          kind: "amendCommit",
          id: overview!.head!,
          message: overview!.headMessage!,
        });
      },
      t("Working…"),
      t("Added to the last commit."),
    );
  const ready = !busy && !conflicts.length && files.length > 0;
  const canCommit = ready && !!message.trim();
  const commitLabel = busy
    ? t("Working…")
    : staged.length
      ? tp(staged.length, "Commit {count} file", "Commit {count} files")
      : files.length
        ? tp(
            files.length,
            "Commit {count} changed file",
            "Commit all {count} changed files",
          )
        : t("Commit");
  const lastSubject = overview?.headMessage?.split("\n")[0] ?? "";
  const stash = () =>
    onPrompt({
      title: t("Stash changes"),
      text: t(
        "Puts your uncommitted changes aside and gives you a clean working copy. Bring them back any time from the Changes tab.",
      ),
      fields: [{ label: t("Description (optional)"), optional: true }],
      check: { label: t("Include new files"), value: true },
      submit: t("Stash changes"),
      run: ({ fields, checked }) =>
        act({
          kind: "stashSave",
          message: fields[0] || null,
          includeUntracked: checked,
        }),
    });
  const discardAll = () =>
    onPrompt({
      title: t("Discard all changes"),
      tone: "danger",
      text: tp(
        discardable.length,
        "Discard the changes in {count} file? A new file moves to the trash; an edited file returns to its staged or committed version. This cannot be undone.",
        "Discard the changes in {count} files? New files move to the trash; edited files return to their staged or committed version. This cannot be undone.",
      ),
      submit: t("Discard changes"),
      run: async () =>
        void sync.perform(root, async () => {
          let failure: unknown;
          for (const change of discardable)
            await onDiscard(change).catch((error) => (failure ??= error));
          if (failure) throw failure;
        }),
    });
  const commitMenu = () =>
    compactMenu<ContextAction>([
      backend.supports("gitNetwork") && {
        label: t("Commit and push"),
        description: status.upstream
          ? t("Saves the commit and sends it to {remote}.", {
              remote: status.upstream,
            })
          : t("Publish the branch first."),
        disabled: !canCommit || !status.upstream,
        run: () => commit(true),
      },
      managed && {
        label: t("Add to the last commit"),
        description:
          status.upstream && !status.ahead
            ? t("It is already on the remote, so you will have to force push.")
            : t("Puts the changes into “{subject}”.", { subject: lastSubject }),
        disabled: !ready || !!status.operation || !lastSubject,
        run: amend,
      },
    ]);
  const changesMenu = () =>
    compactMenu<ContextAction>([
      managed && {
        label: t("Stash changes…"),
        description: t("Puts your changes aside for later."),
        disabled: busy || !overview?.head,
        run: stash,
      },
      backend.supports("gitDiscard") && {
        label: t("Discard all changes…"),
        danger: true,
        disabled: busy || !discardable.length,
        run: discardAll,
      },
    ]);
  const stashActions = (item: GitStashInfo) => [
    {
      label: t("Bring back"),
      description: t("Restores the changes and removes this stash."),
      disabled: busy,
      run: () =>
        perform(
          { kind: "stashPop", index: item.index, id: item.id },
          t("Changes restored."),
        ),
    },
    {
      label: t("Apply a copy"),
      description: t("Restores the changes and keeps this stash."),
      disabled: busy,
      run: () =>
        perform(
          { kind: "stashApply", index: item.index, id: item.id },
          t("Changes restored."),
        ),
    },
    { label: t("Show changes"), run: () => openStash(item) },
    null,
    {
      label: t("Delete…"),
      danger: true,
      disabled: busy,
      run: () =>
        onPrompt({
          title: t("Delete stash"),
          tone: "danger",
          text: t("Delete “{name}” and the changes in it?", {
            name: stashName(item.message).name,
          }),
          submit: t("Delete stash"),
          run: () => act({ kind: "stashDrop", index: item.index, id: item.id }),
        }),
    },
  ];
  const openStash = (item: GitStashInfo) =>
    onOpenCommit({
      id: item.id,
      shortId: item.id.slice(0, 7),
      subject: stashName(item.message).name,
      authorName: "",
      authoredAt: item.createdAt,
    });

  const resolve = (path: string, side: "ours" | "theirs") =>
    onPrompt({
      title: side === "ours" ? t("Keep current") : t("Use incoming"),
      tone: "warning",
      text: t(
        "{path} will hold only this version. Edits you made in it while resolving the conflict are lost.",
        { path },
      ),
      submit: t("Use this version"),
      run: () => act({ kind: "resolveConflict", path, side }),
    });
  const file = (change: GitChange) => {
    const conflict = conflicts.includes(change);
    const partly = isStaged(change) && isUnstaged(change);
    const ticked = isStaged(change) && !partly;
    // An untracked nested repository is reported as `folder/`.
    const path = change.path.replace(/\/$/, "");
    const separator = path.lastIndexOf("/");
    // A new or renamed file stays one when it is edited after staging.
    const code = conflict
      ? "U"
      : ticked || (partly && change.worktree === "M")
        ? change.index
        : change.worktree;
    const label = changeLabel(code);
    const toggle = ticked
      ? t("Unstage {path}", { path })
      : t("Stage {path}", { path });
    const target = {
      path: change.path,
      change,
      staged: ticked,
      deleted:
        change.worktree === "D" ||
        (change.index === "D" && change.worktree === " "),
    };
    return (
      <li
        className="git-file"
        key={change.path}
        data-conflict={conflict || undefined}
        onContextMenu={(event) => fileActions.onContext(event, target)}
        onKeyDown={(event) => fileActions.onKey(event, target)}
      >
        {!conflict && (
          <label className="git-stage-toggle" title={toggle}>
            <Tick
              label={toggle}
              {...tick(change)}
              disabled={busy || !canWrite}
              onChange={() => stage([change], !ticked)}
            />
          </label>
        )}
        <button
          type="button"
          className="git-file-open"
          aria-label={
            conflict
              ? t("Open {path}", { path })
              : ticked
                ? t("View staged diff for {path}", { path })
                : t("View diff for {path}", { path })
          }
          title={
            change.originalPath ? `${change.originalPath} → ${path}` : path
          }
          onClick={() =>
            conflict ? onOpenFile(change.path) : onDiff(change.path, ticked)
          }
        >
          <ResourceIcon path={path} size={15} badge />
          <span
            className="git-file-label"
            data-deleted={code === "D" || undefined}
          >
            <span className="git-file-name">{path.slice(separator + 1)}</span>
            {separator > 0 && (
              <span className="git-file-directory">
                {path.slice(0, separator)}
              </span>
            )}
          </span>
        </button>
        <span className="git-row-actions">
          {!conflict &&
            canDiscard(change) &&
            backend.supports("gitDiscard") && (
              <IconButton
                title={t("Discard changes…")}
                disabled={busy}
                onClick={() => fileActions.onDiscard(change)}
              >
                <Undo2 size={13} />
              </IconButton>
            )}
          <IconButton
            title={t("Source control actions for {path}", { path })}
            aria-haspopup="menu"
            onClick={(event) => fileActions.onContext(event, target)}
          >
            <Ellipsis size={14} />
          </IconButton>
        </span>
        <span
          className="git-file-icon"
          data-status={code}
          title={label.name}
          aria-label={label.name}
          role="img"
        >
          {label.letter}
        </span>
        {conflict && managed && (
          <div className="git-conflict-actions">
            <button
              type="button"
              className="button"
              title={
                status.operation === "rebase"
                  ? t("Uses the version you are rebasing onto")
                  : t("Uses the version from {branch}", {
                      branch: status.branch,
                    })
              }
              disabled={busy}
              onClick={() => resolve(change.path, "ours")}
            >
              {t("Keep current")}
            </button>
            <button
              type="button"
              className="button"
              title={t("Uses the version being brought in")}
              disabled={busy}
              onClick={() => resolve(change.path, "theirs")}
            >
              {t("Use incoming")}
            </button>
            <button
              type="button"
              className="button"
              title={t("Edit the file by hand first, then mark it as resolved")}
              disabled={busy}
              onClick={() => stage([change], true)}
            >
              {t("Mark as resolved")}
            </button>
          </div>
        )}
      </li>
    );
  };
  const group = (
    kind: "conflict" | "stash",
    title: string,
    count: number,
    children: ReactNode,
  ) =>
    count > 0 && (
      <section className="git-group" aria-label={title}>
        <header>
          <button
            type="button"
            className="git-group-toggle"
            aria-expanded={!collapsed[kind]}
            aria-controls={`${id}-${kind}`}
            onClick={() =>
              setCollapsed((current) => ({
                ...current,
                [kind]: !current[kind],
              }))
            }
          >
            <span>{title}</span>
            <span className="git-count">{count}</span>
            {collapsed[kind] ? (
              <ChevronRight size={12} />
            ) : (
              <ChevronDown size={12} />
            )}
          </button>
        </header>
        <ul
          className="git-file-list"
          id={`${id}-${kind}`}
          hidden={collapsed[kind]}
        >
          {children}
        </ul>
      </section>
    );
  return (
    <>
      <div className="git-groups">
        {group(
          "conflict",
          t("Conflicts"),
          conflicts.length,
          conflicts.map(file),
        )}
        {files.length > 0 && (
          <section className="git-group" aria-label={t("Changes")}>
            {canWrite && (
              <header>
                <label className="git-check git-select-all">
                  <Tick
                    label={t("Select all")}
                    checked={allTicked}
                    mixed={
                      !allTicked &&
                      ticks.some(({ checked, mixed }) => checked || mixed)
                    }
                    disabled={busy}
                    onChange={() =>
                      unstaged.length
                        ? stage(unstaged, true)
                        : stage(staged, false)
                    }
                  />
                  {t("Select all")}
                </label>
                {changesMenu().length > 0 && (
                  <IconButton
                    title={t("Actions for all changes")}
                    aria-haspopup="menu"
                    onClick={(event) =>
                      menu.open(
                        event,
                        t("Actions for all changes"),
                        changesMenu(),
                      )
                    }
                  >
                    <Ellipsis size={14} />
                  </IconButton>
                )}
              </header>
            )}
            <ul className="git-file-list">{files.map(file)}</ul>
          </section>
        )}
        {!status.changes.length && (
          <div className="git-clean">
            <Check size={20} />
            <p>{t("No changes to commit.")}</p>
            <span>{t("Files you edit show up here.")}</span>
          </div>
        )}
        {group(
          "stash",
          t("Stashed changes"),
          overview?.stashes.length ?? 0,
          overview?.stashes.map((item) => {
            const { name, branch } = stashName(item.message);
            const label = t("Actions for {name}", { name });
            return (
              <li
                key={item.id}
                className="git-ref"
                {...menu.row(label, () => stashActions(item))}
              >
                <button
                  type="button"
                  className="git-ref-open"
                  title={t("Show changes")}
                  onClick={() => openStash(item)}
                >
                  <Archive size={14} aria-hidden="true" />
                  <span className="git-ref-text">
                    <span className="git-ref-name">{name}</span>
                    <span className="git-ref-detail">
                      {[branch, commitTime(item.createdAt)]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </button>
                <IconButton
                  title={label}
                  aria-haspopup="menu"
                  onClick={(event) =>
                    menu.open(event, label, stashActions(item))
                  }
                >
                  <Ellipsis size={14} />
                </IconButton>
              </li>
            );
          }),
        )}
      </div>
      {children}
      {canWrite && (
        <form
          className="commit-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (canCommit) commit(false);
          }}
        >
          <textarea
            aria-label={t("Commit message")}
            placeholder={t("Describe what you changed")}
            value={message}
            onChange={(event) =>
              state.update(root, { message: event.target.value })
            }
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey))
                return;
              event.preventDefault();
              event.currentTarget.form!.requestSubmit();
            }}
            readOnly={busy}
            rows={3}
          />
          <div className="commit-actions git-split-button">
            <button
              type="submit"
              className="button commit-button"
              title={
                message.trim()
                  ? t("Commit to {branch}", { branch: status.branch })
                  : t("Enter commit message")
              }
              disabled={!canCommit}
            >
              <Check size={13} />
              <span>{commitLabel}</span>
            </button>
            {commitMenu().length > 0 && (
              <button
                type="button"
                className={canCommit ? "button commit-button" : "button"}
                title={t("More commit actions")}
                aria-label={t("More commit actions")}
                aria-haspopup="menu"
                onClick={(event) =>
                  menu.open(event, t("More commit actions"), commitMenu())
                }
              >
                <ChevronDown size={13} />
              </button>
            )}
          </div>
          {managed && canUndoCommit(status, overview) && (
            <div className="git-last-commit">
              <Check size={13} aria-hidden="true" />
              <span title={overview?.headMessage ?? undefined}>
                {lastSubject}
              </span>
              <button
                type="button"
                className="button"
                title={t(
                  "Takes the last commit back. Its changes and message stay here.",
                )}
                disabled={busy}
                onClick={onUndoCommit}
              >
                {t("Undo")}
              </button>
            </div>
          )}
        </form>
      )}
      {fileActions.menu}
      {fileActions.dialogs}
      {menu.view}
    </>
  );
}
