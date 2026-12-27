import { useId, useState } from "react";
import type { ReactNode } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  GitBranch,
  Globe,
  Plus,
  Search,
  Tag,
} from "./icons";
import type { GitBranchInfo, GitOverview, GitStatus, GitTagInfo } from "./api";
import type { ContextAction } from "./ContextMenu";
import type { GitPrompt } from "./GitDialog";
import { commitTime, splitRemoteBranch, type GitAction } from "./git-model";
import { IconButton } from "./ui";
import { useT } from "./i18n";
import useGitMenu from "./useGitMenu";
import { compactMenu } from "./workspace-backend";

export default function GitBranches({
  status,
  overview,
  busy,
  act,
  perform,
  onPrompt,
  onNewBranch,
  onNewTag,
  onAddRemote,
  onFetch,
  onPublish,
  onOpenCommit,
}: {
  status: GitStatus;
  overview: GitOverview;
  busy: boolean;
  /** Rejects on failure, for dialogs. */
  act: (action: GitAction, done?: string) => Promise<void>;
  /** Shows a failure in the panel. */
  perform: (action: GitAction, done?: string) => void;
  onPrompt: (prompt: GitPrompt) => void;
  onNewBranch: (from?: { id: string; label: string }) => void;
  onNewTag: (at?: { id: string; label: string }) => void;
  onAddRemote: () => void;
  onFetch: (remote: string) => void;
  onPublish: () => void;
  onOpenCommit: (id: string, title: string) => void;
}) {
  const { t } = useT();
  const id = useId();
  const menu = useGitMenu();
  const [query, setQuery] = useState("");
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const matches = <T extends { name: string }>(items: T[]) =>
    items.filter((item) =>
      item.name.toLowerCase().includes(query.trim().toLowerCase()),
    );
  const copy = (name: string): ContextAction => ({
    label: t("Copy name"),
    run: () => void writeText(name),
  });
  const combine = (name: string, reference: string) => [
    {
      label: t("Merge into {branch}", { branch: status.branch }),
      description: t("Adds its commits to your current branch."),
      disabled: busy || status.detached,
      run: () =>
        perform({ kind: "merge", reference }, t("Merged {name}.", { name })),
    },
    {
      label: t("Rebase {branch} onto this", { branch: status.branch }),
      description: t("Moves your commits on top of it."),
      disabled: busy || status.detached,
      run: () =>
        perform(
          { kind: "rebase", reference },
          t("Rebased onto {name}.", { name }),
        ),
    },
  ];
  const switchTo = (name: string) =>
    perform({ kind: "switchBranch", name }, t("Switched to {name}.", { name }));
  const branchActions = (branch: GitBranchInfo) => {
    const { name } = branch;
    return compactMenu<ContextAction>([
      !branch.current && {
        label: t("Switch to this branch"),
        disabled: busy,
        run: () => switchTo(name),
      },
      branch.current &&
        !status.upstream && {
          label: t("Publish branch"),
          description: t("Puts this branch on the remote for others to see."),
          disabled: busy || !overview.remotes.length,
          run: onPublish,
        },
      {
        label: t("New branch from here…"),
        disabled: busy,
        run: () => onNewBranch({ id: branch.id, label: name }),
      },
      null,
      ...(branch.current ? [] : combine(name, `refs/heads/${name}`)),
      null,
      {
        label: t("Rename…"),
        disabled: busy,
        run: () =>
          onPrompt({
            title: t("Rename branch"),
            fields: [{ label: t("Branch name"), value: name, name: true }],
            submit: t("Rename"),
            run: ({ fields }) =>
              act({ kind: "renameBranch", from: name, to: fields[0] }),
          }),
      },
      copy(name),
      null,
      !branch.current && {
        label: t("Delete…"),
        danger: true,
        disabled: busy,
        run: () =>
          onPrompt({
            title: t("Delete branch"),
            tone: "danger",
            text: t(
              "Delete {name} from this computer? A copy on the remote stays there.",
              { name },
            ),
            check: {
              label: t("Delete even if its commits are not merged"),
              value: false,
            },
            submit: t("Delete branch"),
            run: ({ checked }) =>
              act({ kind: "deleteBranch", name, force: checked }),
          }),
      },
    ]);
  };
  const checkOutRemote = (branch: GitBranchInfo) => {
    const parts = splitRemoteBranch(branch.name, overview);
    if (!parts) return;
    if (overview.branches.some((local) => local.name === parts.name))
      switchTo(parts.name);
    else
      perform(
        { kind: "trackBranch", ...parts },
        t("Switched to {name}.", { name: parts.name }),
      );
  };
  const remoteBranchActions = (branch: GitBranchInfo) => {
    const parts = splitRemoteBranch(branch.name, overview);
    return compactMenu<ContextAction>([
      {
        label: t("Switch to this branch"),
        description: t("Creates a copy on this computer if there is none."),
        disabled: busy || !parts,
        run: () => checkOutRemote(branch),
      },
      {
        label: t("New branch from here…"),
        disabled: busy,
        run: () => onNewBranch({ id: branch.id, label: branch.name }),
      },
      null,
      ...combine(branch.name, `refs/remotes/${branch.name}`),
      null,
      copy(branch.name),
      null,
      !!parts && {
        label: t("Delete from remote…"),
        danger: true,
        disabled: busy,
        run: () =>
          onPrompt({
            title: t("Delete remote branch"),
            tone: "danger",
            text: t(
              "Delete {name} from {remote} for everyone who uses it? This cannot be undone from here.",
              parts,
            ),
            submit: t("Delete branch"),
            run: () => act({ kind: "deleteRemoteBranch", ...parts }),
          }),
      },
    ]);
  };
  const tagActions = (tag: GitTagInfo) =>
    compactMenu<ContextAction>([
      {
        label: t("Open commit"),
        run: () => onOpenCommit(tag.id, tag.name),
      },
      {
        label: t("Check out"),
        description: t("Shows the files as they were at this point."),
        disabled: busy,
        run: () =>
          perform(
            { kind: "checkoutCommit", id: tag.id },
            t("Switched to {name}.", { name: tag.name }),
          ),
      },
      {
        label: t("New branch from here…"),
        disabled: busy,
        run: () => onNewBranch({ id: tag.id, label: tag.name }),
      },
      null,
      ...overview.remotes.map(({ name: remote }) => ({
        label: t("Push to {remote}", { remote }),
        disabled: busy,
        run: () =>
          perform(
            { kind: "pushTag", remote, name: tag.name },
            t("Push complete."),
          ),
      })),
      copy(tag.name),
      null,
      {
        label: t("Delete…"),
        danger: true,
        disabled: busy,
        run: () =>
          onPrompt({
            title: t("Delete tag"),
            tone: "danger",
            text: t(
              "Delete {name} from this computer? A copy on the remote stays there.",
              { name: tag.name },
            ),
            submit: t("Delete tag"),
            run: () => act({ kind: "deleteTag", name: tag.name }),
          }),
      },
    ]);
  const remoteActions = (name: string, url: string) => [
    {
      label: t("Fetch"),
      description: t("Checks the remote for new commits."),
      disabled: busy,
      run: () => onFetch(name),
    },
    { label: t("Copy address"), run: () => void writeText(url) },
    {
      label: t("Change address…"),
      disabled: busy,
      run: () =>
        onPrompt({
          title: t("Change the address of {name}", { name }),
          // The shown address has no credentials, so it is not a safe starting value.
          fields: [{ label: t("Repository URL"), placeholder: url }],
          submit: t("Save"),
          run: ({ fields }) =>
            act({ kind: "setRemoteUrl", name, url: fields[0] }),
        }),
    },
    null,
    {
      label: t("Remove…"),
      danger: true,
      disabled: busy,
      run: () =>
        onPrompt({
          title: t("Remove remote"),
          tone: "danger",
          text: t(
            "Disconnect this project from {name}? The repository at that address is not changed.",
            { name },
          ),
          submit: t("Remove"),
          run: () => act({ kind: "removeRemote", name }),
        }),
    },
  ];
  const section = (
    key: string,
    title: string,
    count: number,
    open: boolean,
    action: ReactNode,
    children: ReactNode,
  ) => {
    // A search shows every section that has a match.
    const expanded = query ? count > 0 : (toggled[key] ?? open);
    return (
      <section className="git-group" aria-label={title}>
        <header>
          <button
            type="button"
            className="git-group-toggle"
            aria-expanded={expanded}
            aria-controls={`${id}-${key}`}
            onClick={() =>
              setToggled((current) => ({ ...current, [key]: !expanded }))
            }
          >
            <span>{title}</span>
            <span className="git-count">{count}</span>
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
          {action}
        </header>
        <ul className="git-file-list" id={`${id}-${key}`} hidden={!expanded}>
          {children}
        </ul>
      </section>
    );
  };
  const row = (item: {
    key: string;
    name: string;
    detail: string;
    title: string;
    icon: ReactNode;
    badge?: ReactNode;
    current?: boolean;
    actions: () => (ContextAction | null)[];
    run?: () => void;
  }) => {
    const label = t("Actions for {name}", { name: item.name });
    return (
      <li
        key={item.key}
        className="git-ref"
        data-current={item.current || undefined}
        {...menu.row(label, item.actions)}
      >
        <button
          type="button"
          className="git-ref-open"
          title={item.title}
          aria-current={item.current || undefined}
          disabled={busy && !item.current}
          onClick={(event) =>
            item.run ? item.run() : menu.open(event, label, item.actions())
          }
        >
          {item.icon}
          <span className="git-ref-text">
            <span className="git-ref-name">{item.name}</span>
            <span className="git-ref-detail">{item.detail}</span>
          </span>
          {item.badge}
        </button>
        <IconButton
          title={label}
          aria-haspopup="menu"
          onClick={(event) => menu.open(event, label, item.actions())}
        >
          <Ellipsis size={14} />
        </IconButton>
      </li>
    );
  };
  const detail = (item: { subject: string; committedAt: string }) =>
    `${commitTime(item.committedAt)} · ${item.subject}`;
  const add = (title: string, run: () => void, disabled = false) => (
    <IconButton title={title} disabled={busy || disabled} onClick={run}>
      <Plus size={14} />
    </IconButton>
  );
  const local = matches(overview.branches);
  const remote = matches(overview.remoteBranches);
  const tags = matches(overview.tags);
  const remotes = matches(overview.remotes);
  return (
    <div className="git-branches">
      <div className="git-search">
        <Search size={13} aria-hidden="true" />
        <input
          type="search"
          aria-label={t("Find a branch or tag")}
          placeholder={t("Find a branch or tag")}
          value={query}
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="git-groups">
        {section(
          "local",
          t("Branches"),
          local.length,
          true,
          add(t("New branch"), () => onNewBranch()),
          local.map((branch) =>
            row({
              key: branch.name,
              name: branch.name,
              detail: detail(branch),
              title: branch.current
                ? t("You are on this branch")
                : t("Switch to {name}", { name: branch.name }),
              icon: branch.current ? (
                <Check size={14} aria-hidden="true" />
              ) : (
                <GitBranch size={14} aria-hidden="true" />
              ),
              badge: <Tracking {...branch} />,
              current: branch.current,
              actions: () => branchActions(branch),
              run: branch.current ? undefined : () => switchTo(branch.name),
            }),
          ),
        )}
        {(remote.length > 0 || !query) &&
          section(
            "remote",
            t("On the remote"),
            remote.length,
            false,
            null,
            remote.map((branch) =>
              row({
                key: branch.name,
                name: branch.name,
                detail: detail(branch),
                title: t("Switch to {name}", { name: branch.name }),
                icon: <Globe size={14} aria-hidden="true" />,
                actions: () => remoteBranchActions(branch),
                run: () => checkOutRemote(branch),
              }),
            ),
          )}
        {(tags.length > 0 || !query) &&
          section(
            "tags",
            t("Tags"),
            tags.length,
            false,
            add(t("New tag"), () => onNewTag(), !overview.head),
            tags.map((tag) =>
              row({
                key: tag.name,
                name: tag.name,
                detail: detail(tag),
                title: t("Open commit"),
                icon: <Tag size={14} aria-hidden="true" />,
                actions: () => tagActions(tag),
                run: () => onOpenCommit(tag.id, tag.name),
              }),
            ),
          )}
        {(remotes.length > 0 || !query) &&
          section(
            "remotes",
            t("Remotes"),
            remotes.length,
            true,
            add(t("Add remote"), onAddRemote),
            remotes.length
              ? remotes.map(({ name, url }) =>
                  row({
                    key: name,
                    name,
                    detail: url,
                    title: url,
                    icon: <Globe size={14} aria-hidden="true" />,
                    actions: () => remoteActions(name, url),
                  }),
                )
              : !query && (
                  <li className="git-hint">
                    {t(
                      "Add the address of a repository on GitHub, GitLab or another server to back up and share this project.",
                    )}
                  </li>
                ),
          )}
        {overview.limited && (
          <p className="git-hint">
            {t("Only the 1000 most recent branches and tags are shown.")}
          </p>
        )}
      </div>
      {menu.view}
    </div>
  );
}

/** Commits to push and pull, or that the branch exists only here. */
export function Tracking({
  upstream,
  ahead = 0,
  behind = 0,
}: {
  upstream?: string | null;
  ahead?: number;
  behind?: number;
}) {
  const { t, tp } = useT();
  if (upstream === null)
    return <span className="git-count">{t("local only")}</span>;
  if (!ahead && !behind) return null;
  const title = [
    ahead > 0 && tp(ahead, "{count} commit to push", "{count} commits to push"),
    behind > 0 &&
      tp(behind, "{count} commit to pull", "{count} commits to pull"),
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <span className="git-tracking" role="img" aria-label={title} title={title}>
      {ahead > 0 && <span>↑{ahead}</span>}
      {behind > 0 && <span>↓{behind}</span>}
    </span>
  );
}
