import { useEffect, useState } from "react";
import { Ellipsis, GitCommitHorizontal, History } from "./icons";
import { errorMessage } from "./api";
import { useBackend } from "./workspace-backend";
import type { GitCommitSummary, GitHistoryPage, GitOverview } from "./api";
import type { ContextAction } from "./ContextMenu";
import { commitTime } from "./git-model";
import { IconButton } from "./ui";
import useGitMenu from "./useGitMenu";
import { useT } from "./i18n";

/** Branches and tags that point at each commit, the current branch first. */
function commitRefs(overview?: GitOverview) {
  const refs = new Map<string, { kind: string; name: string }[]>();
  const add = (kind: string, items: { id: string; name: string }[] = []) => {
    for (const { id, name } of items)
      refs.set(id, [...(refs.get(id) ?? []), { kind, name }]);
  };
  add(
    "current",
    overview?.branches.filter((branch) => branch.current),
  );
  add(
    "branch",
    overview?.branches.filter((branch) => !branch.current),
  );
  add("remote", overview?.remoteBranches);
  add("tag", overview?.tags);
  return refs;
}

export default function GitHistory({
  root,
  path,
  overview,
  allBranches = false,
  onAllBranches,
  actions,
  onOpenCommit,
}: {
  root: string;
  path?: string;
  /** Adds branch labels and the choice between this branch and all of them. */
  overview?: GitOverview;
  /** The choice to start with; `onAllBranches` reports a new one. */
  allBranches?: boolean;
  onAllBranches?: (all: boolean) => void;
  actions?: (commit: GitCommitSummary) => (ContextAction | null)[];
  onOpenCommit: (commit: GitCommitSummary) => void;
}) {
  const { t } = useT();
  const backend = useBackend();
  const menu = useGitMenu();
  const head = overview?.head;
  const [history, setHistory] = useState<GitHistoryPage>();
  const [request, setRequest] = useState<{
    skip: number;
    tips: string[] | null;
  }>({ skip: 0, tips: head && !allBranches ? [head] : null });
  const [all, setAll] = useState(allBranches || !head);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void backend
      .invoke<GitHistoryPage>("git_history", { root, path, ...request })
      .then((page) => {
        if (current)
          setHistory((previous) => ({
            ...page,
            commits: request.skip
              ? [...(previous?.commits ?? []), ...page.commits]
              : page.commits,
          }));
      })
      .catch((error) => {
        if (current) setError(errorMessage(error));
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [backend, root, path, request]);
  const load = (next: typeof request) => {
    setBusy(true);
    setError("");
    setRequest(next);
  };
  const refs = commitRefs(overview);
  return (
    <div className="git-history">
      {head ? (
        <div className="git-scope" role="group" aria-label={t("Show commits")}>
          {[false, true].map((value) => (
            <button
              key={String(value)}
              type="button"
              aria-pressed={all === value}
              onClick={() => {
                if (all === value) return;
                setAll(value);
                onAllBranches?.(value);
                load({ skip: 0, tips: value ? null : [head] });
              }}
            >
              {value ? t("All branches") : t("This branch")}
            </button>
          ))}
        </div>
      ) : (
        path && (
          <div className="git-history-heading">
            <span title={path}>{path}</span>
          </div>
        )
      )}
      <div className="git-history-scroll">
        <ol className="git-history-list" aria-label={t("Commit history")}>
          {history?.commits.map((commit) => {
            const label = t("Actions for {name}", { name: commit.shortId });
            return (
              <li
                key={commit.id}
                className="git-history-item"
                {...(actions && menu.row(label, () => actions(commit)))}
              >
                <button
                  type="button"
                  className="git-history-entry"
                  onClick={() => onOpenCommit(commit)}
                  title={`${commit.subject}\n${commit.authorName} · ${new Date(commit.authoredAt).toLocaleString()}\n${commit.id}`}
                >
                  <GitCommitHorizontal size={15} />
                  <span className="git-history-entry-content">
                    <span className="git-history-subject">
                      {commit.subject || t("(no subject)")}
                    </span>
                    {refs.has(commit.id) && (
                      <span className="git-refs">
                        {refs.get(commit.id)!.map(({ kind, name }) => (
                          <span key={`${kind}:${name}`} data-kind={kind}>
                            {name}
                          </span>
                        ))}
                      </span>
                    )}
                    <span className="git-history-meta">
                      <span className="git-history-author">
                        {commit.authorName}
                      </span>
                      <time dateTime={commit.authoredAt}>
                        {commitTime(commit.authoredAt)}
                      </time>
                      <code>{commit.shortId}</code>
                    </span>
                  </span>
                </button>
                {actions && (
                  <IconButton
                    title={label}
                    aria-haspopup="menu"
                    onClick={(event) =>
                      menu.open(event, label, actions(commit))
                    }
                  >
                    <Ellipsis size={14} />
                  </IconButton>
                )}
              </li>
            );
          })}
        </ol>
        {busy && (
          <p className="sidebar-empty" role="status">
            {t("Loading commits…")}
          </p>
        )}
        {error && (
          <div className="git-history-error" role="alert">
            <p>{error}</p>
            <button
              type="button"
              className="button"
              onClick={() => load({ ...request })}
            >
              {t("Retry")}
            </button>
          </div>
        )}
        {!busy && !error && history && !history.commits.length && (
          <div className="git-clean">
            <History size={22} />
            <p>{t("No commits yet.")}</p>
            <span>{t("Your commit history will appear here.")}</span>
          </div>
        )}
        {!busy && !error && history?.hasMore && (
          <button
            type="button"
            className="button git-history-more"
            onClick={() =>
              load({ skip: history.commits.length, tips: history.tips })
            }
          >
            {t("Load more commits")}
          </button>
        )}
      </div>
      {menu.view}
    </div>
  );
}
