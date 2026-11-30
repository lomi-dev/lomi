import { agentCommit, agentDiff, readAgentGit, useAgentGit } from "./agent-git";
import { DisclosureSummary } from "./ui";
import ResourceIcon from "./ResourceIcon";
import { useEffect, useMemo, useState } from "react";
import { FileDiff, GitCommitHorizontal } from "./icons";
import { errorMessage } from "./api";
import { useBackend } from "./workspace-backend";
import type { GitCommitDetails, GitCommitDiff, GitCommitSummary } from "./api";
import { diffLines } from "./git-diff";
import { useGitFileActions } from "./GitFileActions";
import { useT } from "./i18n";

export default function CommitDetails({
  root,
  commitId,
  agentPanelId,
  agentRestricted = false,
  onOpenFile,
  onOpenCommit,
  onError,
}: {
  root: string;
  commitId: string;
  agentPanelId?: string;
  agentRestricted?: boolean;
  onOpenFile: (path: string) => void;
  onOpenCommit: (commit: GitCommitSummary) => void;
  onError: (message: string) => void;
}) {
  const { t, tp } = useT();
  const backend = useBackend();
  const agentSource = useAgentGit(agentPanelId);
  const [details, setDetails] = useState<GitCommitDetails>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [selectedPath, setSelectedPath] = useState<string>();
  const [diff, setDiff] = useState<{
    path: string;
    result?: GitCommitDiff;
    error?: string;
  }>();
  const [diffRevision, setDiffRevision] = useState(0);
  const actions = useGitFileActions({
    root,
    onDiff: setSelectedPath,
    onOpenFile,
    onOpenCommit,
    onError,
  });
  useEffect(() => {
    let current = true;
    setDetails(undefined);
    setError("");
    const load = agentRestricted
      ? (agentSource && revision === 0
          ? Promise.resolve(agentSource.body)
          : readAgentGit(agentSource)
        ).then(agentCommit)
      : backend.invoke<GitCommitDetails>("git_commit_details", {
          root,
          id: commitId,
        });
    void load
      .then((details) => {
        if (!current) return;
        setDetails(details);
        setSelectedPath(details.files[0]?.path);
      })
      .catch((error) => {
        if (current) setError(errorMessage(error));
      });
    return () => {
      current = false;
    };
  }, [backend, root, commitId, revision, agentRestricted, agentSource]);
  const selectedFile = details?.files.find(
    (file) => file.path === selectedPath,
  );
  useEffect(() => {
    if (!selectedFile) return;
    let current = true;
    setDiff(undefined);
    const load = agentRestricted
      ? readAgentGit(agentSource, selectedFile.path).then(agentDiff)
      : backend.invoke<GitCommitDiff>("git_commit_diff", {
          root,
          id: commitId,
          path: selectedFile.path,
          originalPath: selectedFile.originalPath,
        });
    void load
      .then((result) => {
        if (current) setDiff({ path: selectedFile.path, result });
      })
      .catch((error) => {
        if (current)
          setDiff({ path: selectedFile.path, error: errorMessage(error) });
      });
    return () => {
      current = false;
    };
  }, [
    backend,
    root,
    commitId,
    selectedFile,
    diffRevision,
    agentRestricted,
    agentSource,
  ]);
  if (error)
    return (
      <div className="commit-view-message" role="alert">
        <h2>{t("Unable to load commit")}</h2>
        <p>{error}</p>
        <button
          type="button"
          className="button"
          onClick={() => setRevision((value) => value + 1)}
        >
          {t("Retry")}
        </button>
      </div>
    );
  if (!details)
    return (
      <div className="commit-view-message" role="status">
        {t("Loading commit…")}
      </div>
    );
  const { commit, files } = details;
  const additions = files.reduce((sum, file) => sum + (file.additions ?? 0), 0);
  const deletions = files.reduce((sum, file) => sum + (file.deletions ?? 0), 0);
  const currentDiff = diff?.path === selectedPath ? diff : undefined;
  return (
    <article
      className="commit-details"
      aria-label={t("Commit {id}", { id: commit.shortId })}
    >
      <header className="commit-details-header">
        <div className="commit-details-title">
          <GitCommitHorizontal size={20} />
          <h1>{commit.subject || t("(no subject)")}</h1>
        </div>
        <dl className="commit-metadata">
          <div>
            <dt>{t("Commit")}</dt>
            <dd>
              <code>{commit.id}</code>
            </dd>
          </div>
          <div>
            <dt>{t("Author")}</dt>
            <dd>
              {commit.authorName}
              {!details.parentsUnknown && <> &lt;{details.authorEmail}&gt;</>}
              <time dateTime={commit.authoredAt}>
                {new Date(commit.authoredAt).toLocaleString()}
              </time>
            </dd>
          </div>
          {!details.parentsUnknown && (
            <div>
              <dt>{t("Committer")}</dt>
              <dd>
                {details.committerName} &lt;{details.committerEmail}&gt;
                <time dateTime={details.committedAt}>
                  {new Date(details.committedAt).toLocaleString()}
                </time>
              </dd>
            </div>
          )}
          {!!details.parents.length && (
            <div>
              <dt>{details.parents.length > 1 ? t("Parents") : t("Parent")}</dt>
              <dd>
                {details.parents.map((parent) => (
                  <code key={parent}>{parent}</code>
                ))}
              </dd>
            </div>
          )}
        </dl>
        <details className="commit-full-message">
          <DisclosureSummary>{t("Full commit message")}</DisclosureSummary>
          <pre>{details.message}</pre>
        </details>
      </header>
      {!!details.omittedEntries && (
        <p className="commit-diff-notice" role="status">
          {tp(
            details.omittedEntries,
            "{count} secret or unsupported file entry omitted.",
            "{count} secret or unsupported file entries omitted.",
          )}
        </p>
      )}
      {details.statisticsUnavailable && (
        <p className="commit-diff-notice">
          {t("Line statistics are unavailable for this view.")}
        </p>
      )}
      <div className="commit-files-heading">
        <span>
          {tp(files.length, "{count} changed file", "{count} changed files")}
        </span>
        {!details.statisticsUnavailable && (
          <span className="commit-file-stats">
            <span className="diff-additions">+{additions}</span>
            <span className="diff-deletions">−{deletions}</span>
          </span>
        )}
        <span className="commit-comparison">
          {details.parentsUnknown
            ? null
            : details.parents.length
              ? details.parents.length > 1
                ? t("Compared with first parent {id}", {
                    id: details.parents[0].slice(0, 7),
                  })
                : t("Compared with parent {id}", {
                    id: details.parents[0].slice(0, 7),
                  })
              : t("Initial commit")}
        </span>
      </div>
      {!files.length ? (
        <div className="commit-view-message">
          {details.omittedEntries
            ? t("No permitted file changes are available.")
            : t("This commit has no file changes.")}
        </div>
      ) : (
        <div className="commit-changes">
          <nav className="commit-file-list" aria-label={t("Changed files")}>
            {files.map((file) => (
              <button
                type="button"
                key={file.path}
                className="commit-file-entry"
                aria-current={file.path === selectedPath ? "true" : undefined}
                onClick={() => setSelectedPath(file.path)}
                onContextMenu={(event) =>
                  actions.onContext(event, { path: file.path })
                }
                onKeyDown={(event) => actions.onKey(event, { path: file.path })}
                title={
                  file.originalPath
                    ? `${file.originalPath} → ${file.path}`
                    : file.path
                }
              >
                <span className="commit-file-status" data-status={file.status}>
                  {file.status}
                </span>
                <span className="commit-file-path">{file.path}</span>
                <span className="commit-file-stats">
                  {details.statisticsUnavailable ? null : file.additions ===
                    null ? (
                    t("Binary")
                  ) : (
                    <>
                      <span className="diff-additions">+{file.additions}</span>
                      <span className="diff-deletions">−{file.deletions}</span>
                    </>
                  )}
                </span>
              </button>
            ))}
          </nav>
          <section className="commit-file-diff" aria-label={t("File changes")}>
            <header>
              <ResourceIcon
                path={`${root}/${selectedPath}`}
                size={14}
                fallback={FileDiff}
              />
              <span>
                {selectedFile?.originalPath
                  ? `${selectedFile.originalPath} → ${selectedFile.path}`
                  : selectedPath}
              </span>
            </header>
            {currentDiff?.error ? (
              <div className="commit-view-message" role="alert">
                <p>{currentDiff.error}</p>
                <button
                  type="button"
                  className="button"
                  onClick={() => setDiffRevision((value) => value + 1)}
                >
                  {t("Retry diff")}
                </button>
              </div>
            ) : !currentDiff?.result ? (
              <div className="commit-view-message" role="status">
                {t("Loading diff…")}
              </div>
            ) : (
              <>
                {currentDiff.result.truncated && (
                  <p className="commit-diff-notice" role="status">
                    {t(
                      "This diff is too large to display in full. Showing the first 2 MiB or 20,000 lines.",
                    )}
                  </p>
                )}
                {currentDiff.result.patch ? (
                  <div
                    className="commit-patch"
                    tabIndex={0}
                    role="region"
                    aria-label={t("Diff for {path}", {
                      path: selectedPath ?? "",
                    })}
                  >
                    <Patch patch={currentDiff.result.patch} />
                  </div>
                ) : (
                  <div className="commit-view-message">
                    {t("No text changes in this file.")}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}
      {actions.menu}
      {actions.dialogs}
    </article>
  );
}

export function Patch({
  patch,
  fullFile = false,
}: {
  patch: string;
  fullFile?: boolean;
}) {
  const lines = useMemo(
    () =>
      diffLines(patch).filter(
        (line) =>
          !fullFile ||
          line.oldLine !== undefined ||
          line.newLine !== undefined ||
          line.text.startsWith("\\ No newline"),
      ),
    [patch, fullFile],
  );
  return (
    <pre className="commit-patch-lines">
      <code>
        {lines.map((line, index) => (
          <span className={`diff-line diff-line-${line.kind}`} key={index}>
            <span className="diff-line-number" aria-hidden="true">
              {line.oldLine}
            </span>
            <span className="diff-line-number" aria-hidden="true">
              {line.newLine}
            </span>
            <span className="diff-line-text">{line.text || " "}</span>
          </span>
        ))}
      </code>
    </pre>
  );
}
