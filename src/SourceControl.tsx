import { useId, useState, useSyncExternalStore } from "react";
import {
  ArrowDown,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  CircleAlert,
  FolderGit2,
  Info,
  Layers,
  RefreshCw,
} from "./icons";
import { errorMessage } from "./api";
import type { GitChange, GitCommitSummary, GitStatus } from "./api";
import { Tracking } from "./GitBranches";
import GitRepository from "./GitRepository";
import { changeLabel, gitErrorHint } from "./git-model";
import type { SourceControlState } from "./source-control-state";
import useGitMenu from "./useGitMenu";
import useGitSync, { type GitHandlers } from "./useGitSync";
import { Modal } from "./ui";
import { useT } from "./i18n";
import { useBackend } from "./workspace-backend";

export default function SourceControl({
  projectRoot,
  repositories,
  state,
  errors,
  limited,
  loading = false,
  onDiff,
  onOpenCommit,
  onOpenFile,
  onDiscard,
  onError,
  ...handlers
}: GitHandlers & {
  projectRoot: string;
  repositories: GitStatus[];
  state: SourceControlState;
  errors: { root: string; message: string }[];
  limited: boolean;
  loading?: boolean;
  onDiff: (root: string, path: string, staged: boolean) => void;
  onOpenCommit: (root: string, commit: GitCommitSummary) => void;
  onOpenFile: (root: string, path: string) => void;
  onDiscard: (root: string, change: GitChange) => Promise<void>;
  onError: (message: string) => void;
}) {
  const { t, tp } = useT();
  const backend = useBackend();
  useSyncExternalStore(state.subscribe, state.snapshot);
  const menu = useGitMenu();
  const [scanDetails, setScanDetails] = useState(false);
  const [creating, setCreating] = useState(false);
  const selectedRoot = state.selection(projectRoot);
  const select = (root: string | null) => state.select(projectRoot, root);
  const active =
    repositories.length === 1
      ? repositories[0]
      : repositories.find((repository) => repository.root === selectedRoot);
  const label = (root: string) => {
    const project = projectRoot.replace(/\\/g, "/").replace(/\/$/, "");
    const path = root.replace(/\\/g, "/");
    const relative = path.startsWith(`${project}/`)
      ? path.slice(project.length + 1)
      : path === project
        ? "."
        : root;
    return relative === "."
      ? projectRoot.split(/[\\/]/).at(-1) || root
      : relative;
  };
  const createRepository = async () => {
    setCreating(true);
    try {
      await backend.invoke("git_init", { root: projectRoot });
    } catch (error) {
      onError(errorMessage(error));
    } finally {
      setCreating(false);
      handlers.onRefresh();
    }
  };
  // Any deep folder limits the scan; it only matters while choosing a repository.
  const partial = limited && !active && !loading;
  const switcher = t("Switch repository");
  return (
    <div className="sidebar-panel source-panel">
      {(errors.length > 0 || partial) && (
        <button
          type="button"
          className="git-scan-notice"
          data-tone={errors.length ? "error" : undefined}
          onClick={() => setScanDetails(true)}
        >
          {errors.length ? <CircleAlert size={13} /> : <Info size={13} />}
          <span>
            {errors.length
              ? t("Some repositories could not be read")
              : t("Only part of this folder was scanned")}
          </span>
        </button>
      )}
      {scanDetails && (
        <Modal
          title={t("Repository scan")}
          onClose={() => setScanDetails(false)}
        >
          <div className="dialog-form dialog-layout">
            <div className="dialog-content source-scan-details">
              {errors.map((error, index) => (
                <p key={`${error.root}:${index}`}>
                  <strong>{label(error.root)}</strong>: {error.message}
                </p>
              ))}
              {errors.length > 0 && (
                <p>
                  {t(
                    "Some repositories could not be refreshed. Previously loaded statuses are kept until the next successful refresh.",
                  )}
                </p>
              )}
              {limited && (
                <p>
                  {t(
                    "Only part of this folder was scanned. Open a more specific project folder to see other repositories.",
                  )}
                </p>
              )}
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="button"
                onClick={() => setScanDetails(false)}
              >
                {t("Close")}
              </button>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setScanDetails(false);
                  handlers.onRefresh();
                }}
              >
                {t("Retry repository scan")}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {repositories.length > 1 && active && (
        <button
          type="button"
          className="source-repository"
          title={switcher}
          aria-haspopup="menu"
          onClick={(event) =>
            menu.open(event, switcher, [
              {
                label: t("All repositories"),
                icon: <Layers size={14} />,
                run: () => select(null),
              },
              null,
              ...repositories.map((repository) => ({
                label: label(repository.root),
                icon:
                  repository === active ? (
                    <Check size={14} />
                  ) : (
                    <FolderGit2 size={14} />
                  ),
                badge: repository.changes.length || undefined,
                run: () => select(repository.root),
              })),
            ])
          }
        >
          <FolderGit2 size={14} aria-hidden="true" />
          <span className="source-repository-name">{label(active.root)}</span>
          <span className="git-count">
            {tp(
              repositories.length,
              "{count} repository",
              "{count} repositories",
            )}
          </span>
          <ChevronsUpDown size={13} aria-hidden="true" />
        </button>
      )}
      {active ? (
        <GitRepository
          key={active.root}
          status={active}
          state={state}
          {...handlers}
          onDiff={(path, staged) => onDiff(active.root, path, staged)}
          onOpenCommit={(commit) => onOpenCommit(active.root, commit)}
          onOpenFile={(path) => onOpenFile(active.root, path)}
          onDiscard={(change) => onDiscard(active.root, change)}
          onError={onError}
        />
      ) : repositories.length > 1 ? (
        <AllRepositories
          repositories={repositories}
          state={state}
          label={label}
          onSelect={select}
          onDiff={onDiff}
          {...handlers}
        />
      ) : loading ? (
        <p className="sidebar-empty" role="status">
          {t("Checking for a Git repository…")}
        </p>
      ) : (
        <div className="git-clean git-start">
          <FolderGit2 size={26} aria-hidden="true" />
          <p>{t("This project does not use Git yet")}</p>
          <span>
            {t(
              "Git keeps the history of your files, so you can go back, try ideas on branches and share your work.",
            )}
          </span>
          {backend.supports("gitManage") && (
            <button
              type="button"
              className="button button-primary"
              disabled={creating}
              onClick={() => void createRepository()}
            >
              {creating ? t("Working…") : t("Create repository")}
            </button>
          )}
        </div>
      )}
      {menu.view}
    </div>
  );
}

/** Every repository of the project with what each one is waiting for. */
function AllRepositories({
  repositories,
  state,
  label,
  onSelect,
  onDiff,
  ...handlers
}: GitHandlers & {
  repositories: GitStatus[];
  state: SourceControlState;
  label: (root: string) => string;
  onSelect: (root: string) => void;
  onDiff: (root: string, path: string, staged: boolean) => void;
}) {
  const { t, tp } = useT();
  const backend = useBackend();
  const id = useId();
  const sync = useGitSync(state, handlers);
  const network = backend.supports("gitNetwork");
  const busy = repositories.some(({ root }) => state.repository(root).busy);
  // Diverged branches need a merge, which the owner starts in the repository.
  const behind = repositories.filter(
    (repository) => repository.behind && !repository.ahead,
  );
  return (
    <div className="source-all">
      <header className="source-heading">
        <span>{t("Repositories")}</span>
        <div className="source-heading-actions">
          {network && behind.length > 0 && (
            <button
              type="button"
              className="button"
              title={t("Downloads new commits and updates your files.")}
              disabled={busy}
              onClick={async () => {
                // Pulling pauses editor writes, so repositories take turns.
                for (const repository of behind) await sync.pull(repository);
              }}
            >
              <ArrowDown size={13} aria-hidden="true" />
              {t("Pull all")}
            </button>
          )}
          {network && (
            <button
              type="button"
              className="button"
              title={t("Checks the remote for new commits.")}
              disabled={busy}
              onClick={() => {
                for (const { root } of repositories) void sync.fetch(root);
              }}
            >
              <RefreshCw size={13} aria-hidden="true" />
              {t("Fetch all")}
            </button>
          )}
        </div>
      </header>
      <div className="source-all-list">
        {repositories.map((repository, index) => {
          const { root, branch, changes } = repository;
          const name = label(root);
          const { busy, remoteStatus, error, changesCollapsed } =
            state.repository(root);
          const listId = `${id}-${index}`;
          return (
            <section
              className="source-all-repository"
              key={root}
              aria-label={name}
            >
              <div className="source-all-row">
                <button
                  type="button"
                  className="icon-button"
                  aria-expanded={!changesCollapsed && changes.length > 0}
                  aria-controls={listId}
                  disabled={!changes.length}
                  title={
                    changesCollapsed
                      ? t("Expand {name}", { name })
                      : t("Collapse {name}", { name })
                  }
                  aria-label={
                    changesCollapsed
                      ? t("Expand {name}", { name })
                      : t("Collapse {name}", { name })
                  }
                  onClick={() =>
                    state.update(root, { changesCollapsed: !changesCollapsed })
                  }
                >
                  {changesCollapsed || !changes.length ? (
                    <ChevronRight size={13} aria-hidden="true" />
                  ) : (
                    <ChevronDown size={13} aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  className="source-all-repository-heading"
                  title={root}
                  onClick={() => onSelect(root)}
                >
                  <span className="source-all-repository-name">{name}</span>
                  <span className="source-all-branch">
                    {branch}
                    {" · "}
                    {busy && remoteStatus
                      ? remoteStatus
                      : changes.length
                        ? tp(
                            changes.length,
                            "{count} change",
                            "{count} changes",
                          )
                        : t("no changes")}
                  </span>
                </button>
                <Tracking {...repository} />
              </div>
              {error && (
                <p className="git-hint text-error" role="alert" title={error}>
                  {gitErrorHint(error) || error}
                </p>
              )}
              <div id={listId} hidden={changesCollapsed}>
                {changes.flatMap((change) => {
                  const entries: { staged: boolean; code: string }[] = [];
                  if (![" ", "?", "!"].includes(change.index))
                    entries.push({ staged: true, code: change.index });
                  if (![" ", "!"].includes(change.worktree))
                    entries.push({ staged: false, code: change.worktree });
                  return entries.map(({ staged, code }) => (
                    <button
                      key={`${change.path}:${staged}`}
                      type="button"
                      className="source-all-file"
                      title={
                        staged
                          ? t("Staged: {path}", { path: change.path })
                          : t("Working: {path}", { path: change.path })
                      }
                      onClick={() => onDiff(root, change.path, staged)}
                    >
                      <span>{change.path}</span>
                      {staged && (
                        <span className="git-count">{t("staged")}</span>
                      )}
                      <span
                        className="git-file-icon"
                        data-status={code}
                        title={changeLabel(code).name}
                      >
                        {changeLabel(code).letter}
                      </span>
                    </button>
                  ));
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
