import {
  TunnelWorkspaceChannel,
  type HostTunnel,
} from "../../remote-web/src/core/tunnel";
import type { WorkspaceContext } from "../../remote-web/src/explorer";
import type {
  FileEntry,
  GitCommitDetails,
  GitCommitDiff,
  GitFileDiff,
  GitHistoryPage,
  GitRepositoryScan,
} from "./api";
import type { FileOperation } from "./explorer-model";
import { t } from "./i18n";
import {
  branchName,
  commitFiles,
  commitSummary,
  EntryIndex,
  fileEntries,
  gitStatus,
  patchText,
  pickRemote,
  pickSelector,
  repositoryRoot,
  type HostDiffFile,
  type HostEntry,
  type HostRepository,
  type HostStatusEntry,
} from "./remote-backend-model";
import type { BackendFeature, WorkspaceBackend } from "./workspace-backend";

const PAGE = 200;
const MAX_PAGES = 5;
const PREVIEW_BYTES = 64 * 1024;
const NETWORK_TIMEOUT_MS = 120_000;
// shortcut: at most this many expanded folders are watched (one Host stream each);
// deeper ones refresh on Refresh or when a watched parent changes.
const MAX_WATCHES = 24;
const WATCH_LINGER_MS = 1000;

type Json = Record<string, any>;

interface Repository {
  host: HostRepository;
  head: string;
  index: string;
  stateToken: string;
  /** Status entries by repository-relative path. */
  entries: Map<string, HostStatusEntry>;
}

interface Watch {
  listeners: Set<(directories: string[]) => void>;
  channel: TunnelWorkspaceChannel;
  timer?: ReturnType<typeof setTimeout>;
}

/** What the Host protocol lacks: these controls are hidden for a remote workspace. */
const UNSUPPORTED = new Set<BackendFeature>([
  "fileTrash",
  "fileClipboard",
  "fileDrag",
  "contentSearch",
  "absolutePaths",
  "terminalHere",
  "gitPullRebase",
  "gitForcePush",
  "gitDiscard",
  "gitIgnore",
  "gitFileHistory",
  "gitManage",
  "rootChanges",
]);

/**
 * The local views' workspace calls answered by a Host over the device tunnel: paths map to
 * the Host's entry ids, Git calls to its repository ids and state tokens. Mutations are
 * sent once with a new operation id; an unconfirmed outcome is reported, never replayed.
 */
export class RemoteWorkspaceBackend implements WorkspaceBackend {
  readonly gitPollMs = 15_000;
  readonly remote = true;
  private readonly channel: TunnelWorkspaceChannel;
  private readonly index: EntryIndex;
  private readonly repositories = new Map<string, Repository>();
  private readonly watches = new Map<string, Watch>();
  private readonly shows = new Map<
    string,
    { files: HostDiffFile[]; truncated: boolean }
  >();
  private disposed = false;

  constructor(
    private readonly tunnel: HostTunnel,
    private readonly workspaceId: string,
    private readonly context: () => WorkspaceContext,
    readonly root: string,
    private readonly capabilities: ReadonlySet<string>,
  ) {
    this.channel = new TunnelWorkspaceChannel(tunnel, workspaceId);
    this.index = new EntryIndex(workspaceId);
  }

  dispose() {
    this.disposed = true;
    for (const watch of this.watches.values()) {
      clearTimeout(watch.timer);
      void watch.channel.close();
    }
    this.watches.clear();
    void this.channel.close();
  }

  supports(feature: BackendFeature) {
    if (feature === "fileWrite") return this.capabilities.has("files.write");
    if (feature === "gitWrite") return this.capabilities.has("git.write");
    if (feature === "gitNetwork")
      return (
        this.capabilities.has("git.write") &&
        this.capabilities.has("git.network")
      );
    return !UNSUPPORTED.has(feature);
  }

  invoke<T>(command: string, args: Json): Promise<T> {
    const handler = (this.commands as Record<string, (args: Json) => unknown>)[
      command
    ];
    if (!handler)
      return Promise.reject(
        new Error(t("This action is not available for remote workspaces.")),
      );
    return Promise.resolve(handler(args)) as Promise<T>;
  }

  private readonly commands = {
    list_directory: ({ relative }: Json): Promise<FileEntry[]> =>
      this.list(relative),
    git_repositories: (): Promise<GitRepositoryScan> => this.scan(),
    git_stage: ({ root, paths, stage }: Json) => {
      const repository = this.repository(root);
      const entries = (paths as string[]).flatMap(
        (path) => repository.entries.get(path) ?? [],
      );
      return this.mutate(stage ? "git.stage" : "git.unstage", {
        expected: { head: repository.head, index: repository.index },
        paths: stage
          ? entries.map(({ entryId, fileRevision }) => ({
              entryId,
              fileRevision,
            }))
          : entries.map((entry) => entry.entryId),
        repositoryId: repository.host.repositoryId,
      });
    },
    git_commit: ({ root, message }: Json) => {
      const repository = this.repository(root);
      return this.mutate("git.commit", {
        expected: { head: repository.head, index: repository.index },
        message,
        repositoryId: repository.host.repositoryId,
      });
    },
    git_remotes: ({ root }: Json) =>
      this.repository(root).host.remotes.map((remote) => remote.displayName),
    git_fetch: ({ root, remote }: Json) => this.network("fetch", root, remote),
    git_push: ({ root, remote }: Json) => this.network("push", root, remote),
    git_pull: ({ root }: Json) => this.network("pull", root),
    git_history: ({ root, skip, tips }: Json): Promise<GitHistoryPage> =>
      this.history(root, skip ? (tips as string[]) : null),
    git_diff: ({ root, path, staged }: Json): Promise<GitFileDiff> =>
      this.diff(root, path, staged),
    git_commit_details: ({ root, id }: Json): Promise<GitCommitDetails> =>
      this.commitDetails(root, id),
    git_commit_diff: async ({
      root,
      id,
      path,
    }: Json): Promise<GitCommitDiff> => {
      const key = `${root}\n${id}`;
      if (!this.shows.has(key)) await this.commitDetails(root, id);
      const show = this.shows.get(key)!;
      const files = show.files.filter((file) => file.displayName === path);
      return {
        patch: patchText(files),
        truncated: show.truncated || files.some((file) => file.truncated),
      };
    },
  };

  async watch(
    _root: string,
    relatives: string[],
    onChange: (directories: string[]) => void,
  ) {
    const added: Array<[string, Watch]> = [];
    for (const relative of relatives) {
      let watch = this.watches.get(relative);
      if (!watch) {
        const entryId = this.index.entryId(relative);
        if (!entryId || this.watches.size >= MAX_WATCHES) continue;
        watch = this.openWatch(relative, entryId);
      }
      clearTimeout(watch.timer);
      watch.listeners.add(onChange);
      added.push([relative, watch]);
    }
    return () => {
      for (const [relative, watch] of added) {
        watch.listeners.delete(onChange);
        if (watch.listeners.size) continue;
        // Expanding a folder re-registers every watched folder: keep the stream briefly.
        watch.timer = setTimeout(() => {
          if (watch.listeners.size || this.watches.get(relative) !== watch)
            return;
          this.watches.delete(relative);
          void watch.channel.close();
        }, WATCH_LINGER_MS);
      }
    };
  }

  private openWatch(relative: string, entryId: string) {
    const channel = new TunnelWorkspaceChannel(this.tunnel, this.workspaceId);
    const watch: Watch = { listeners: new Set(), channel };
    this.watches.set(relative, watch);
    const subscribe = () =>
      channel
        .call({
          method: "files.watch",
          params: { context: this.context(), entryId, cursor: null },
        } as never)
        .catch(() => this.dropWatch(relative, watch));
    channel.subscribe((message) => {
      if (message.kind !== 5) return;
      let frame: Json;
      try {
        frame = JSON.parse(new TextDecoder().decode(message.bytes));
      } catch {
        return this.dropWatch(relative, watch);
      }
      for (const listener of watch.listeners) listener([relative]);
      if (frame.type === "invalidated")
        void channel
          .sendFileWatchFrame({
            type: "ack",
            data: {
              context: frame.data.context,
              subscriptionId: frame.data.subscriptionId,
              throughSeq: frame.data.watchSeq,
              cursor: frame.data.cursor,
            },
          })
          .catch(() => this.dropWatch(relative, watch));
      else if (frame.type === "resyncRequired") void subscribe();
    });
    channel.onClose(() => this.dropWatch(relative, watch));
    void subscribe();
    return watch;
  }

  private dropWatch(relative: string, watch: Watch) {
    if (this.watches.get(relative) === watch) this.watches.delete(relative);
    void watch.channel.close();
  }

  // ---- files ----

  private async rpc(method: string, params: Json, timeoutMs?: number) {
    if (this.disposed) throw new Error(t("The Host connection closed."));
    const raw = (await this.channel.call(
      { method, params: { context: this.context(), ...params } } as never,
      timeoutMs,
    )) as Json;
    if (raw?.type === "error")
      throw new Error(raw.error?.message || raw.error?.code);
    if (raw?.type !== "result" || raw.result?.method !== method)
      throw new Error(t("The Host returned an unexpected response."));
    return raw.result.params as Json;
  }

  private async list(relative: string): Promise<FileEntry[]> {
    const entryId =
      this.index.entryId(relative) ?? (await this.resolve(relative));
    const listed: HostEntry[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await this.rpc("files.list", {
        parentEntryId: entryId,
        limit: PAGE,
        cursor,
      });
      listed.push(...(result.entries as HostEntry[]));
      cursor = result.nextCursor ?? null;
      if (!result.truncated || !cursor) break;
    }
    this.index.setListing(relative, listed);
    return fileEntries(this.root, relative, listed);
  }

  /** The entry id of a path, listing its parents when they were not listed yet. */
  private async resolve(relative: string): Promise<string> {
    const known = this.index.entryId(relative);
    if (known) return known;
    const slash = relative.lastIndexOf("/");
    await this.list(slash < 0 ? "" : relative.slice(0, slash));
    const entryId = this.index.entryId(relative);
    if (!entryId) throw new Error(t("This file no longer exists on the Host."));
    return entryId;
  }

  /** A read-only preview of a workspace file: the first 64 KiB as text, or null for binary. */
  async preview(relative: string) {
    await this.resolve(relative);
    const entry = this.index.get(relative)!;
    const read = await this.rpc("files.read", {
      entryId: entry.entryId,
      fileRevision: entry.fileRevision,
      offset: "0",
      maxBytes: PREVIEW_BYTES,
    });
    let text: string | null = null;
    const label =
      read.encoding === "utf8"
        ? "utf-8"
        : read.encoding === "utf16Le"
          ? "utf-16le"
          : read.encoding === "utf16Be"
            ? "utf-16be"
            : null;
    if (label && read.content instanceof Uint8Array)
      try {
        text = new TextDecoder(label, { fatal: true }).decode(read.content);
      } catch {
        text = null;
      }
    return { name: entry.displayName, text, truncated: !!read.truncated };
  }

  /** The Explorer's create, rename and delete; other operations are not offered remotely. */
  async operate(relative: string, operation: FileOperation): Promise<boolean> {
    const parent = (path: string) =>
      path.slice(0, Math.max(0, path.lastIndexOf("/")));
    const directory = async (path: string) =>
      (await this.rpc("files.stat", {
        entryId: await this.resolve(path),
        fileRevision: null,
      })) as HostEntry;
    if (operation.kind === "newFile" || operation.kind === "newFolder") {
      const folder = await directory(relative);
      await this.mutate(
        operation.kind === "newFile" ? "files.create" : "files.mkdir",
        {
          parentEntryId: folder.entryId,
          parentRevision: folder.fileRevision,
          name: operation.name,
          destination: "absent",
        },
      );
      return true;
    }
    if (
      !relative ||
      (operation.kind !== "rename" && operation.kind !== "delete")
    )
      throw new Error(t("This action is not available for remote workspaces."));
    await this.resolve(relative);
    const entry = this.index.get(relative)!;
    const folder = await directory(parent(relative));
    if (operation.kind === "rename")
      await this.mutate("files.rename", {
        entryId: entry.entryId,
        fileRevision: entry.fileRevision,
        sourceParentId: folder.entryId,
        sourceParentRevision: folder.fileRevision,
        targetParentId: folder.entryId,
        targetParentRevision: folder.fileRevision,
        name: operation.name,
        destination: "absent",
      });
    else
      await this.mutate("files.remove", {
        entryId: entry.entryId,
        fileRevision: entry.fileRevision,
        parentEntryId: folder.entryId,
        parentRevision: folder.fileRevision,
        confirmation: "confirmed",
      });
    return true;
  }

  /** Sends one mutation; resolves only when the Host confirms it committed. */
  private async mutate(method: string, params: Json, timeoutMs?: number) {
    if (this.disposed) throw new Error(t("The Host connection closed."));
    const operationId = crypto.randomUUID();
    let raw: Json;
    try {
      raw = (await this.channel.call(
        {
          method,
          params: {
            ...params,
            mutation: { context: this.context(), operationId },
          },
        } as never,
        timeoutMs,
      )) as Json;
    } catch {
      throw new Error(unknownOutcome());
    }
    if (raw?.type === "error") {
      if (raw.error?.effect === "none" && raw.error?.code !== "OUTCOME_UNKNOWN")
        throw new Error(raw.error.message || raw.error.code);
      throw new Error(unknownOutcome());
    }
    const receipt = raw?.result?.params as Json | undefined;
    if (
      raw?.type !== "result" ||
      receipt?.operationId !== operationId ||
      receipt.originalMethod !== method
    )
      throw new Error(unknownOutcome());
    if (receipt.state === "succeeded") return;
    if (receipt.state === "failed" || receipt.state === "cancelled")
      throw new Error(t("The Host did not complete the change."));
    throw new Error(unknownOutcome());
  }

  // ---- Git ----

  private repository(root: string) {
    const repository = this.repositories.get(root);
    if (!repository)
      throw new Error(t("This repository is no longer available on the Host."));
    return repository;
  }

  private async scan(): Promise<GitRepositoryScan> {
    const { repositories } = await this.rpc("git.repositories", {});
    const scan: GitRepositoryScan = {
      repositories: [],
      errors: [],
      limited: false,
    };
    this.repositories.clear();
    for (const host of repositories as HostRepository[]) {
      const root = repositoryRoot(this.root, host);
      try {
        const entries: HostStatusEntry[] = [];
        let status: Json | undefined;
        for (let page = 0; page < MAX_PAGES; page++) {
          const next = await this.rpc("git.status", {
            repositoryId: host.repositoryId,
            limit: PAGE,
            ...(status
              ? { cursor: status.nextCursor, stateToken: status.stateToken }
              : {}),
          });
          if (status && next.stateToken !== status.stateToken) {
            entries.length = 0;
            page = -1;
            status = undefined;
            continue;
          }
          status = next;
          entries.push(...(next.entries as HostStatusEntry[]));
          if (!next.truncated || !next.nextCursor) break;
          if (page === MAX_PAGES - 1) scan.limited = true;
        }
        const result = gitStatus(root, branchName(host), entries);
        this.repositories.set(root, {
          host,
          head: status!.head,
          index: status!.index,
          stateToken: status!.stateToken,
          entries: new Map(
            result.changes.map((change, index) => [
              change.path,
              entries[index],
            ]),
          ),
        });
        scan.repositories.push(result);
      } catch (error) {
        scan.errors.push({
          root,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return scan;
  }

  private async network(
    action: "fetch" | "pull" | "push",
    root: string,
    name?: string,
  ) {
    const repository = this.repository(root);
    const remote = pickRemote(repository.host.remotes, name);
    if (!remote)
      throw new Error(
        t(
          "No Git remote is configured. Add a remote in a terminal, then try again.",
        ),
      );
    const selector = pickSelector(remote, action);
    if (!selector)
      throw new Error(
        t("The Host offers no reference of {remote} for this action.", {
          remote: remote.displayName,
        }),
      );
    await this.mutate(
      `git.${action}`,
      {
        expectedRefs: remote.refsStateToken,
        refId: selector.refId,
        remoteId: remote.remoteId,
        repositoryId: repository.host.repositoryId,
        ...(action === "pull"
          ? {
              expected: { head: repository.head, index: repository.index },
              expectedWorktree: repository.stateToken,
              mode: "ff-only",
            }
          : {}),
      },
      NETWORK_TIMEOUT_MS,
    );
  }

  /** `tips` carries the Host's log cursor and state token of the previous page. */
  private async history(
    root: string,
    tips: string[] | null,
  ): Promise<GitHistoryPage> {
    const repository = this.repository(root);
    const [cursor, stateToken] = tips ?? [];
    const log = await this.rpc("git.log", {
      repositoryId: repository.host.repositoryId,
      stateToken: stateToken ?? repository.stateToken,
      limit: 50,
      ...(cursor ? { cursor } : {}),
    });
    return {
      commits: log.commits.map(commitSummary),
      hasMore: !!log.nextCursor,
      tips: log.nextCursor ? [log.nextCursor, log.stateToken] : [],
    };
  }

  private async diff(
    root: string,
    path: string,
    staged: boolean,
  ): Promise<GitFileDiff> {
    const repository = this.repository(root);
    const entry = repository.entries.get(path);
    if (!entry)
      return { patch: "", truncated: false, notice: t("No changes.") };
    const files: HostDiffFile[] = [];
    let truncated = false;
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await this.rpc("git.diff", {
        repositoryId: repository.host.repositoryId,
        stateToken: repository.stateToken,
        entryId: entry.entryId,
        view: staged ? "index" : "worktree",
        limit: PAGE,
        ...(cursor ? { cursor } : {}),
      });
      files.push(...result.files);
      truncated = !!result.truncated;
      cursor = result.nextCursor ?? null;
      if (!cursor) break;
    }
    return {
      patch: patchText(files),
      truncated: truncated || files.some((file) => file.truncated),
      notice: files.some((file) => file.binary)
        ? t("Binary file — no preview.")
        : null,
    };
  }

  private async commitDetails(
    root: string,
    id: string,
  ): Promise<GitCommitDetails> {
    const repository = this.repository(root);
    const files: HostDiffFile[] = [];
    let show: Json = {};
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      show = await this.rpc("git.show", {
        repositoryId: repository.host.repositoryId,
        stateToken: repository.stateToken,
        objectId: id,
        limit: PAGE,
        ...(cursor ? { cursor } : {}),
      });
      files.push(...show.diff.files);
      cursor = show.diff.nextCursor ?? null;
      if (!cursor) break;
    }
    // One cached commit is enough: the commit view reads its files' diffs from it.
    this.shows.clear();
    this.shows.set(`${root}\n${id}`, {
      files,
      truncated: !!show.diff.truncated || !!cursor,
    });
    const commit = commitSummary(show.commit);
    return {
      commit,
      parentsUnknown: true,
      authorEmail: "",
      committerName: "",
      committerEmail: "",
      committedAt: commit.authoredAt,
      parents: [],
      message: commit.subject,
      files: commitFiles(files),
    };
  }
}

const unknownOutcome = () =>
  t(
    "The Host did not confirm the result. Refresh to see the current state before trying again.",
  );
