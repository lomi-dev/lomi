import { useId, useRef, useState, useSyncExternalStore } from "react";
import type {
  ClipboardEvent as ReactClipboardEvent,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
} from "react";
import ResourceIcon from "./ResourceIcon";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { api, errorMessage, macOS } from "./api";
import type { FileEntry, GitCommitSummary, GitStatus } from "./api";
import {
  normalizePath,
  parentPath,
  repositoryForPath,
  gitFilePath,
} from "./explorer-model";
import type { FileOperation } from "./explorer-model";
import ContextMenu from "./ContextMenu";
import { Modal } from "./ui";
import GitHistory from "./GitHistory";
import { useT } from "./i18n";
import { compactMenu, useBackend } from "./workspace-backend";

export interface ExplorerClipboard {
  root: string;
  relative: string;
  cut: boolean;
}

let clipboard: ExplorerClipboard | undefined;
const clipboardListeners = new Set<() => void>();

const subscribeClipboard = (listener: () => void) => {
  clipboardListeners.add(listener);
  return () => clipboardListeners.delete(listener);
};
const getClipboard = () => clipboard;
const setClipboard = (next: ExplorerClipboard | undefined) => {
  clipboard = next;
  clipboardListeners.forEach((listener) => listener());
};

interface Props {
  root: string;
  repositories: GitStatus[];
  onTerminal: (path: string) => void;
  onSearch: (relative: string) => void;
  onOpenFile: (relative: string) => void;
  onOpenCommit: (commit: GitCommitSummary, root: string) => void;
  onOperation: (relative: string, operation: FileOperation) => Promise<boolean>;
  onRefresh: () => void;
  onExpand: (relative: string) => void;
  onError: (message: string) => void;
}

export function useExplorerActions(props: Props) {
  const { t } = useT();
  const backend = useBackend();
  const writable = backend.supports("fileWrite");
  const clipboardKeys = backend.supports("fileClipboard");
  const clipboardSnapshot = useSyncExternalStore(
    subscribeClipboard,
    getClipboard,
    getClipboard,
  );
  const [context, setContext] = useState<{
    entry: FileEntry;
    x: number;
    y: number;
    background: boolean;
  }>();
  const [prompt, setPrompt] = useState<{
    entry: FileEntry;
    kind: "rename" | "newFile" | "newFolder" | "trash" | "delete";
  }>();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<FileEntry>();
  const errorId = useId();
  const trigger = useRef<HTMLElement>(null);
  const parent = (entry: FileEntry) =>
    entry.isDirectory
      ? entry.relativePath
      : parentPath(entry.relativePath, props.root);
  const dismiss = () => {
    setContext(undefined);
    if (trigger.current?.isConnected)
      (
        trigger.current.querySelector<HTMLElement>(".tree-entry") ??
        trigger.current
      ).focus({ preventScroll: true });
  };
  const open = (
    entry: FileEntry,
    element: HTMLElement,
    x?: number,
    y?: number,
    background = false,
  ) => {
    trigger.current = element;
    const bounds = element.getBoundingClientRect();
    setContext({
      entry,
      x: x || bounds.left,
      y: y || bounds.bottom,
      background,
    });
  };
  const onContext = (
    event: MouseEvent<HTMLElement>,
    entry: FileEntry,
    background = false,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    if (!busy)
      open(
        entry,
        event.currentTarget,
        event.clientX,
        event.clientY,
        background,
      );
  };
  const ask = (entry: FileEntry, kind: NonNullable<typeof prompt>["kind"]) => {
    if (!writable || (!entry.relativePath && !backend.supports("rootChanges")))
      return;
    if (kind === "trash" && !backend.supports("fileTrash")) kind = "delete";
    setError("");
    setValue(kind === "rename" ? entry.name : "");
    if (kind === "newFile" || kind === "newFolder")
      props.onExpand(parent(entry));
    setPrompt({ entry, kind });
  };
  const run = (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    void action()
      .catch((error) => props.onError(errorMessage(error)))
      .finally(() => setBusy(false));
  };
  const operate = async (relative: string, operation: FileOperation) => {
    if (await props.onOperation(relative, operation)) {
      props.onRefresh();
      return true;
    }
    return false;
  };
  const paste = (entry: FileEntry) => {
    if (!clipboard) return;
    const source = clipboard;
    const destination = parent(entry);
    const sameParent =
      normalizePath(source.root) === normalizePath(props.root) &&
      parentPath(source.relative, source.root) ===
        normalizePath(destination, props.root);
    if (sameParent && source.cut) return;
    run(async () => {
      if (sameParent) {
        await operate(source.relative, { kind: "duplicate" });
        return;
      }
      if (
        (await operate(destination, {
          kind: source.cut ? "move" : "copy",
          sourceRoot: source.root,
          source: source.relative,
        })) &&
        source.cut &&
        clipboard === source
      )
        setClipboard(undefined);
    });
  };
  const copy = (entry: FileEntry, cut: boolean) => {
    if (entry.relativePath)
      setClipboard({ root: props.root, relative: entry.relativePath, cut });
  };
  const onClipboard = (
    event: ReactClipboardEvent<HTMLElement>,
    entry: FileEntry,
  ) => {
    if (
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement ||
      (event.target instanceof HTMLElement && event.target.isContentEditable)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    trigger.current = event.currentTarget;
    if (event.type === "cut") copy(entry, true);
    else if (event.type === "copy") copy(entry, false);
    else if (event.type === "paste") paste(entry);
  };
  const reveal = (entry: FileEntry, reveal: boolean) =>
    run(() =>
      api("open_project_item", {
        root: props.root,
        relative: entry.relativePath,
        reveal,
      }),
    );
  const ignore = (entry: FileEntry, local: boolean) =>
    run(async () => {
      const repository = repositoryForPath(props.repositories, entry.path);
      if (!repository)
        throw new Error(t("This file is no longer in a Git repository."));
      await api("ignore_project_item", {
        root: repository.root,
        relative: gitFilePath(entry.path).slice(
          gitFilePath(repository.root).length + 1,
        ),
        local,
      });
      props.onRefresh();
    });
  const onKey = (event: KeyboardEvent<HTMLElement>, entry: FileEntry) => {
    if (
      busy ||
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement ||
      (event.target instanceof HTMLElement && event.target.isContentEditable)
    )
      return;
    const mod = event.ctrlKey || event.metaKey;
    const fileMod = macOS
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey;
    const clipboardKey = ["x", "c", "v"].includes(event.key.toLowerCase());
    if (
      clipboardKey &&
      (event.ctrlKey || event.metaKey) &&
      (!fileMod || event.altKey || event.shiftKey)
    ) {
      // Prevent the host WebView's native clipboard default from being
      // translated into a ClipboardEvent for the wrong platform shortcut.
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (
      event.key === "ContextMenu" ||
      (event.shiftKey && event.key === "F10")
    ) {
      event.preventDefault();
      event.stopPropagation();
      open(entry, event.currentTarget);
      return;
    }
    let action: (() => void) | undefined;
    if (event.key === "F2" && !mod) action = () => ask(entry, "rename");
    if (event.key === "Delete")
      action = () => ask(entry, mod ? "delete" : "trash");
    if (macOS && event.key === "Backspace" && event.metaKey)
      action = () => ask(entry, event.altKey ? "delete" : "trash");
    if (fileMod && !event.altKey && !event.shiftKey && clipboardKeys) {
      if (event.key.toLowerCase() === "x") action = () => copy(entry, true);
      if (event.key.toLowerCase() === "c") action = () => copy(entry, false);
      if (event.key.toLowerCase() === "v") action = () => paste(entry);
      if (event.key.toLowerCase() === "d" && entry.relativePath)
        action = () =>
          run(() => operate(entry.relativePath, { kind: "duplicate" }));
    }
    if (action) {
      event.preventDefault();
      event.stopPropagation();
      trigger.current = event.currentTarget;
      action();
    }
  };
  const entry = context?.entry;
  const entryRepository =
    entry && repositoryForPath(props.repositories, entry.path);
  const canIgnore =
    entry &&
    entryRepository &&
    gitFilePath(entryRepository.root) !== gitFilePath(entry.path);
  const menu = context && entry && (
    <ContextMenu
      {...context}
      label={t("{name} actions", { name: entry.name })}
      onClose={dismiss}
      actions={compactMenu([
        writable && { label: t("New file"), run: () => ask(entry, "newFile") },
        writable && {
          label: t("New folder"),
          run: () => ask(entry, "newFolder"),
        },
        null,
        entry.isDirectory &&
          backend.supports("contentSearch") && {
            label: t("Search in Folder…"),
            run: () => props.onSearch(entry.relativePath),
          },
        backend.supports("absolutePaths") && {
          label: t("Reveal in File Manager"),
          run: () => reveal(entry, true),
        },
        backend.supports("absolutePaths") && {
          label: t("Open in Default App"),
          run: () => reveal(entry, false),
        },
        backend.supports("terminalHere") && {
          label: t("Open in Terminal"),
          run: () =>
            props.onTerminal(
              entry.isDirectory ? entry.path : parentPath(entry.path),
            ),
        },
        null,
        ...(clipboardKeys
          ? [
              {
                label: t("Cut"),
                shortcut: macOS ? "⌘X" : "Ctrl+X",
                disabled: !entry.relativePath,
                run: () => copy(entry, true),
              },
              {
                label: t("Copy"),
                shortcut: macOS ? "⌘C" : "Ctrl+C",
                disabled: !entry.relativePath,
                run: () => copy(entry, false),
              },
              {
                label: t("Duplicate"),
                shortcut: macOS ? "⌘D" : "Ctrl+D",
                disabled: !entry.relativePath,
                run: () =>
                  run(() => operate(entry.relativePath, { kind: "duplicate" })),
              },
              {
                label: t("Paste"),
                shortcut: macOS ? "⌘V" : "Ctrl+V",
                disabled: !clipboardSnapshot,
                run: () => paste(entry),
              },
            ]
          : []),
        null,
        backend.supports("absolutePaths") && {
          label: t("Copy path"),
          run: () => run(() => writeText(entry.path)),
        },
        {
          label: t("Copy relative path"),
          run: () => run(() => writeText(entry.relativePath || ".")),
        },
        null,
        backend.supports("gitIgnore") && {
          label: t("Add to .gitignore"),
          disabled: !canIgnore,
          run: () => ignore(entry, false),
        },
        backend.supports("gitIgnore") && {
          label: t("Add to .git/info/exclude"),
          disabled: !canIgnore,
          run: () => ignore(entry, true),
        },
        backend.supports("gitFileHistory") && {
          label: t("View history"),
          disabled: !entryRepository,
          run: () => setHistory(entry),
        },
        ...(context.background ||
        !writable ||
        (!entry.relativePath && !backend.supports("rootChanges"))
          ? []
          : [
              null,
              {
                label: t("Rename…"),
                shortcut: "F2",
                run: () => ask(entry, "rename"),
              },
              backend.supports("fileTrash") && {
                label: t("Move to trash…"),
                shortcut: macOS ? "⌘⌫" : "Delete",
                run: () => ask(entry, "trash"),
              },
              {
                label: t("Delete permanently…"),
                shortcut: backend.supports("fileTrash")
                  ? macOS
                    ? "⌥⌘⌫"
                    : "Ctrl+Delete"
                  : macOS
                    ? "⌘⌫"
                    : "Delete",
                danger: true,
                run: () => ask(entry, "delete"),
              },
            ]),
      ])}
    />
  );
  const creating = prompt?.kind === "newFile" || prompt?.kind === "newFolder";
  const deleting = prompt?.kind === "delete" || prompt?.kind === "trash";
  const title =
    prompt?.kind === "rename"
      ? t("Rename")
      : prompt?.kind === "newFile"
        ? t("New file")
        : prompt?.kind === "newFolder"
          ? t("New folder")
          : prompt?.kind === "trash"
            ? t("Move to trash")
            : t("Delete permanently");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !prompt) return;
    if (
      !deleting &&
      (!value.trim() ||
        (prompt.kind === "rename" && value === prompt.entry.name))
    ) {
      setPrompt(undefined);
      requestAnimationFrame(dismiss);
      return;
    }
    setBusy(true);
    setError("");
    const { entry, kind } = prompt;
    const relative = creating ? parent(entry) : entry.relativePath;
    void operate(
      relative,
      kind === "trash" || kind === "delete" ? { kind } : { kind, name: value },
    )
      .then((completed) => {
        if (completed) {
          setPrompt(undefined);
          if (kind === "newFile")
            props.onOpenFile([relative, value].filter(Boolean).join("/"));
        }
      })
      .catch((error) => setError(errorMessage(error)))
      .finally(() => setBusy(false));
  };
  const naming =
    prompt && !deleting
      ? {
          relative: creating ? parent(prompt.entry) : prompt.entry.relativePath,
          node: (
            <form
              className="tree-create"
              onSubmit={submit}
              onContextMenu={(event) => event.stopPropagation()}
            >
              <div className="tree-row">
                <div className="tree-entry">
                  <span className="tree-indent" />
                  <ResourceIcon
                    path={
                      creating
                        ? `${prompt.entry.path}/${value}`
                        : prompt.entry.path
                    }
                    folder={
                      creating
                        ? prompt.kind === "newFolder"
                        : prompt.entry.isDirectory
                    }
                    size={14}
                    badge
                  />
                  <input
                    aria-label={t("{title} name", { title })}
                    aria-invalid={!!error}
                    aria-describedby={error ? errorId : undefined}
                    title={
                      creating
                        ? t("Enter to create, Escape to cancel")
                        : t("Enter to rename, Escape to cancel")
                    }
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    value={value}
                    readOnly={busy}
                    onChange={(event) => setValue(event.target.value)}
                    onFocus={(event) => event.target.select()}
                    onBlur={() => {
                      if (!busy) setPrompt(undefined);
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.nativeEvent.isComposing ||
                        event.nativeEvent.keyCode === 229
                      ) {
                        if (event.key === "Enter") event.preventDefault();
                        return;
                      }
                      if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        if (!busy) {
                          setPrompt(undefined);
                          requestAnimationFrame(dismiss);
                        }
                      }
                    }}
                  />
                </div>
              </div>
              {error && (
                <div
                  id={errorId}
                  className="tree-message text-error"
                  role="alert"
                >
                  {error}
                </div>
              )}
            </form>
          ),
        }
      : undefined;
  const creation = creating ? naming : undefined;
  const rename = prompt?.kind === "rename" ? naming : undefined;
  const dialog = prompt && deleting && (
    <Modal
      protectTheme
      tone="danger"
      title={title}
      closeDisabled={busy}
      onClose={() => {
        if (!busy) setPrompt(undefined);
      }}
    >
      <form className="dialog-form dialog-layout" onSubmit={submit}>
        <div className="dialog-content">
          <p>
            {prompt.kind === "trash"
              ? prompt.entry.isDirectory
                ? t("Move {name} and all its contents to the trash?", {
                    name: prompt.entry.name,
                  })
                : t("Move {name} to the trash?", { name: prompt.entry.name })
              : prompt.entry.isDirectory
                ? t("Permanently delete {name} and all its contents?", {
                    name: prompt.entry.name,
                  })
                : t("Permanently delete {name}?", { name: prompt.entry.name })}
            {prompt.kind === "delete" && ` ${t("This cannot be undone.")}`}
            {!prompt.entry.relativePath &&
              ` ${t("This also closes the project and its terminals.")}`}
          </p>
          {error && (
            <p className="text-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="dialog-actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => setPrompt(undefined)}
          >
            {t("Cancel")}
          </button>
          <button type="submit" className="button text-error" disabled={busy}>
            {busy ? t("Working…") : title}
          </button>
        </div>
      </form>
    </Modal>
  );
  const historyRoot =
    history && repositoryForPath(props.repositories, history.path)?.root;
  const historyDialog = history && historyRoot && (
    <Modal
      title={t("Git History · {name}", { name: history.name })}
      wide
      className="file-history-dialog"
      onClose={() => setHistory(undefined)}
    >
      <div className="dialog-content dialog-history-content">
        <GitHistory
          key={history.path}
          root={historyRoot}
          path={gitFilePath(history.path)
            .slice(gitFilePath(historyRoot).length)
            .replace(/^\//, "")}
          onOpenCommit={(commit) => {
            setHistory(undefined);
            props.onOpenCommit(commit, historyRoot);
          }}
        />
      </div>
    </Modal>
  );
  return {
    onContext,
    onKey,
    onClipboard,
    menu,
    dialog,
    historyDialog,
    busy,
    clipboard: clipboardSnapshot,
    creation,
    rename,
  };
}
