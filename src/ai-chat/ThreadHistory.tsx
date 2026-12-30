import { useRef, useState } from "react";
import { errorMessage } from "../api";
import { msg, useT } from "../i18n";
import { MessageSquare, Pencil, Search, Trash2 } from "../icons";
import { ProviderIcon } from "../ProviderIcon";
import { useSystemClock } from "../system-time";
import { IconButton, Menu, Modal } from "../ui";
import { dayGroup } from "./activity";
import { useChatBackend } from "./chat-backend";
import { removeThread, renameThread, useThreads } from "./thread-runtime";
import type { ProviderEntry, ThreadSummary } from "./types";

type Action = { kind: "rename" | "delete"; thread: ThreadSummary };

const SECTIONS = {
  today: msg("Today"),
  yesterday: msg("Yesterday"),
  week: msg("Last 7 days"),
  older: msg("Older"),
};

/** One chat: its agent, title and when it was last used. */
function ThreadRow({
  thread,
  entries,
  onOpen,
}: {
  thread: ThreadSummary;
  entries: readonly ProviderEntry[];
  onOpen: (thread: ThreadSummary) => void;
}) {
  const { locale } = useT();
  const clock = useSystemClock();
  const entry = entries.find((item) => item.instanceId === thread.instanceId);
  const used = new Date(thread.updatedMs);
  return (
    <button
      type="button"
      className="thread-history-open"
      title={`${thread.title}\n${entry?.label ?? ""} · ${thread.model}`}
      onClick={() => onOpen(thread)}
    >
      {entry ? (
        <ProviderIcon kind={entry.kind} cli={entry.cli} />
      ) : (
        <MessageSquare size={15} aria-hidden="true" />
      )}
      <span className="thread-history-title">{thread.title}</span>
      <time dateTime={used.toISOString()}>
        {dayGroup(thread.updatedMs, Date.now()) === "today"
          ? used.toLocaleTimeString(locale, {
              hour: "numeric",
              minute: "2-digit",
              ...clock,
            })
          : used.toLocaleDateString(locale, { day: "numeric", month: "short" })}
      </time>
    </button>
  );
}

/** The latest chats, under the message field of a new one. */
export function RecentChats({
  project,
  workspaceId,
  entries,
  onOpen,
}: {
  project: string;
  workspaceId: string;
  entries: readonly ProviderEntry[];
  onOpen: (thread: ThreadSummary) => void;
}) {
  const { t } = useT();
  const { threads } = useThreads(project, workspaceId, useChatBackend());
  if (!threads.length) return null;
  return (
    <section className="thread-recent" aria-label={t("Recent chats")}>
      <h2>{t("Recent chats")}</h2>
      <ul>
        {threads.slice(0, 4).map((thread) => (
          <li key={thread.threadId}>
            <ThreadRow thread={thread} entries={entries} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function ThreadHistory({
  project,
  workspaceId,
  activeId,
  entries,
  onOpen,
  onRenamed,
  onDeleted,
  onClose,
}: {
  project: string;
  workspaceId: string;
  activeId: string | null;
  entries: readonly ProviderEntry[];
  onOpen: (thread: ThreadSummary) => void;
  onRenamed: (thread: ThreadSummary) => void;
  onDeleted: (threadId: string) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const backend = useChatBackend();
  const { threads, error, reload } = useThreads(project, workspaceId, backend);
  const [action, setAction] = useState<Action>();
  const [title, setTitle] = useState("");
  const [query, setQuery] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const close = () => {
    setAction(undefined);
    setFailure("");
  };
  async function confirm() {
    if (!action) return;
    setBusy(true);
    setFailure("");
    try {
      if (action.kind === "rename") {
        const next = await renameThread(action.thread, title.trim(), backend);
        onRenamed(next);
      } else {
        await removeThread(action.thread, backend);
        onDeleted(action.thread.threadId);
      }
      close();
      reload();
    } catch (cause) {
      setFailure(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  const needle = query.trim().toLocaleLowerCase();
  const now = Date.now();
  const found = threads.filter((thread) =>
    thread.title.toLocaleLowerCase().includes(needle),
  );
  return (
    <Menu
      className="thread-history"
      // Escape in the rename or delete dialog closes only that dialog.
      onClose={() => action || onClose()}
    >
      <label className="thread-history-search">
        <Search size={14} aria-hidden="true" />
        <input
          type="search"
          autoFocus
          value={query}
          placeholder={t("Search chats")}
          aria-label={t("Search chats")}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {error && <p className="thread-note">{error}</p>}
      {!found.length && !error && (
        <p className="thread-note">
          {threads.length
            ? t("No matching chats")
            : t("No chats in this workspace yet.")}
        </p>
      )}
      <div className="thread-history-list">
        {(Object.keys(SECTIONS) as (keyof typeof SECTIONS)[]).map((section) => {
          const rows = found.filter(
            (thread) => dayGroup(thread.updatedMs, now) === section,
          );
          return (
            rows.length > 0 && (
              <section key={section} aria-label={t(SECTIONS[section])}>
                <h2>{t(SECTIONS[section])}</h2>
                <ul>
                  {rows.map((thread) => (
                    <li
                      key={thread.threadId}
                      data-active={thread.threadId === activeId || undefined}
                    >
                      <ThreadRow
                        thread={thread}
                        entries={entries}
                        onOpen={onOpen}
                      />
                      <IconButton
                        title={t("Rename chat")}
                        onClick={() => {
                          setTitle(thread.title);
                          setAction({ kind: "rename", thread });
                        }}
                      >
                        <Pencil size={13} />
                      </IconButton>
                      <IconButton
                        title={t("Delete chat")}
                        onClick={() => setAction({ kind: "delete", thread })}
                      >
                        <Trash2 size={13} />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              </section>
            )
          );
        })}
      </div>
      {action && (
        <Modal
          title={
            action.kind === "rename" ? t("Rename chat") : t("Delete chat?")
          }
          tone={action.kind === "delete" ? "danger" : undefined}
          initialFocus={action.kind === "rename" ? input : cancel}
          closeDisabled={busy}
          onClose={close}
        >
          <form
            className="dialog-form dialog-layout"
            onSubmit={(event) => {
              event.preventDefault();
              if (action.kind === "delete" || title.trim()) void confirm();
            }}
          >
            <div className="dialog-content">
              {action.kind === "rename" ? (
                <input
                  ref={input}
                  value={title}
                  maxLength={200}
                  aria-label={t("Chat title")}
                  onChange={(event) => setTitle(event.target.value)}
                />
              ) : (
                <p>
                  {t("Delete {title}? This cannot be undone.", {
                    title: action.thread.title,
                  })}
                </p>
              )}
              {failure && <p role="alert">{failure}</p>}
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                ref={cancel}
                className="button"
                disabled={busy}
                onClick={close}
              >
                {t("Cancel")}
              </button>
              <button
                type="submit"
                className="button button-primary"
                disabled={busy || (action.kind === "rename" && !title.trim())}
              >
                {action.kind === "rename" ? t("Rename") : t("Delete")}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </Menu>
  );
}
