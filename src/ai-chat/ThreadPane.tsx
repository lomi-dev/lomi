import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { errorMessage } from "../api";
import { useT } from "../i18n";
import { History, Pencil, Plus, Trash2 } from "../icons";
import { registerChatUsage, registerRemoteChatUsage } from "../chat-usage";
import { newId, type ThreadTab } from "../model";
import LomiSymbol from "../LomiSymbol";
import { IconButton, Modal } from "../ui";
import { useAttachments } from "./attachment-store";
import { localChat, useChatBackend } from "./chat-backend";
import EffortSelect, { loadEfforts, useEfforts } from "./EffortSelect";
import { isPendingQuestion } from "./activity";
import { isNewCommand } from "./commands";
import { effortFor, initialEffort } from "./effort";
import ProviderModelPicker, { type Choice } from "./ProviderModelPicker";
import { decide, editable } from "./send-queue";
import ThreadComposer from "./ThreadComposer";
import ThreadHistory, { RecentChats } from "./ThreadHistory";
import ThreadMessages from "./ThreadMessages";
import ThreadPermissions from "./ThreadPermissions";
import {
  apiMessages,
  createThread,
  getDraft,
  getThreadView,
  answerQuestion,
  respondToApproval,
  copyAttachments,
  steerThread,
  steerUnknown,
  steerUnsupported,
  renameThread,
  rewindThread,
  updateThread,
  setDraft,
  threadTitle,
  useThreadView,
} from "./thread-runtime";
import { providerDefault, useChatProviders } from "./providers";
import type {
  ApprovalDecision,
  Attachment,
  Permissions,
  RewindReport,
  ThreadSummary,
} from "./types";
import "./thread.css";

type TabChange = Partial<Pick<ThreadTab, "threadId" | "title">>;

export default function ThreadPane({
  tab,
  projectPath,
  workspaceId,
  onFocus,
  onChange,
}: {
  tab: ThreadTab;
  projectPath: string;
  workspaceId: string;
  onFocus: () => void;
  onClose: () => void;
  onChange: (change: TabChange) => void;
}) {
  const { t, tp } = useT();
  const queueId = useId();
  const chat = useChatBackend();
  const { entries, settings } = useChatProviders();
  const { view, state } = useThreadView(tab.threadId, chat);
  const thread = state.snapshot?.thread;
  const [draft, setDraftState] = useState(() => getDraft(tab.id));
  const [choice, setChoice] = useState<Choice>();
  // New chats only; undefined keeps the prefill from the defaults.
  const [effortChoice, setEffortChoice] = useState<string | null>();
  const [permissionsChoice, setPermissionsChoice] = useState<Permissions>();
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [rewinding, setRewinding] = useState(false);
  // Transient result of the last rewind; cleared by the next send.
  const [rewound, setRewound] =
    useState<Pick<RewindReport, "skipped" | "context">>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [renaming, setRenaming] = useState<string>();
  const [focusKey, setFocusKey] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const pane = useRef<HTMLElement>(null);
  const attach = useAttachments(tab.id);
  const { importPaths } = attach;
  const steering = useRef(false);
  const op = useRef<{ key: string; id: string } | undefined>(undefined);
  const operation = (key: string) =>
    (op.current = op.current?.key === key ? op.current : { key, id: newId() })
      .id;

  useEffect(() => {
    setChoice(undefined);
    setEffortChoice(undefined);
    setPermissionsChoice(undefined);
  }, [tab.threadId]);
  // Workbench routes native file drops over this pane here (see Workbench.tsx).
  useEffect(() => {
    const element = pane.current;
    if (!element || !chat.supports("fileDrop")) return;
    const listener = (event: Event) => {
      const { type, paths } = (
        event as CustomEvent<{ type: string; paths: string[] }>
      ).detail;
      setDragging(type === "over");
      if (type === "drop") void importPaths(paths);
    };
    element.addEventListener("thread-file-drag", listener);
    return () => element.removeEventListener("thread-file-drag", listener);
  }, [importPaths, chat]);
  // Workbench shortcuts (focus message field, open model picker) arrive here.
  useEffect(() => {
    const element = pane.current;
    if (!element) return;
    const listener = (event: Event) => {
      const command = (event as CustomEvent<string>).detail;
      if (command === "focusChat")
        element
          .querySelector<HTMLElement>(".thread-composer .ProseMirror")
          ?.focus();
      else
        element
          .querySelector<HTMLButtonElement>(
            ".thread-picker-trigger:not(:disabled)",
          )
          ?.click();
    };
    element.addEventListener("thread-command", listener);
    return () => element.removeEventListener("thread-command", listener);
  }, []);
  useEffect(() => {
    if (
      thread &&
      tab.threadId === thread.threadId &&
      thread.title !== tab.title
    )
      onChange({ title: thread.title });
  }, [thread, tab.threadId, tab.title, onChange]);

  const fallback = useMemo<Choice>(() => {
    if (thread) return { instanceId: thread.instanceId, model: thread.model };
    const entry = providerDefault(entries, settings);
    const defaults = settings?.defaults;
    const fb = defaults?.fallback;
    const saved =
      defaults?.instanceId === entry?.instanceId
        ? defaults?.model
        : fb?.instanceId === entry?.instanceId
          ? fb?.model
          : null;
    return {
      instanceId: entry?.instanceId ?? "",
      model: saved || entry?.models[0] || "",
    };
  }, [thread, entries, settings]);
  const value = choice ?? fallback;
  const entry = entries.find((item) => item.instanceId === value.instanceId);
  const usageCli = entry?.kind === "cli" ? entry.cli : null;
  // A remote chat's CLI runs on the Host: its usage comes from the Host, not this machine.
  const localUsage = chat.supports("usage");
  useEffect(() => {
    // No cleanup: usage stays visible while the chat runs in a background tab.
    // Skipped until providers load so a remount never clears the entry.
    if (entries.length)
      (localUsage ? registerChatUsage : registerRemoteChatUsage)(
        tab.id,
        usageCli,
      );
  }, [tab.id, usageCli, localUsage, entries.length]);
  const efforts = useEfforts(entry, value.model);
  const effort = effortFor(
    thread
      ? thread.effort
      : effortChoice === undefined
        ? initialEffort(settings?.defaults, value)
        : effortChoice,
    efforts,
  );
  const items = useMemo(
    () =>
      apiMessages(
        state.snapshot?.messages ?? [],
        state.live,
        state.liveActivity,
      ),
    [state.snapshot, state.live, state.liveActivity],
  );
  const running =
    !!state.snapshot?.messages.some(
      (message) =>
        message.state === "streaming" || message.state === "dispatching",
    ) || state.busy;
  const lastState = state.snapshot?.messages
    .filter((message) => message.role === "assistant")
    .at(-1)?.state;
  const blockReason =
    entry && !entry.available
      ? (entry.unavailableReason ?? t("This provider is unavailable."))
      : !entry
        ? chat.supports("providerSettings")
          ? t("No provider is available. Add one in Settings → Chat AI.")
          : t("No chat provider is available on the Host.")
        : null;

  const edit = useCallback(
    (text: string) => {
      setDraftState(text);
      setDraft(tab.id, text);
      setFocusKey((key) => key + 1);
    },
    [tab.id],
  );
  const changeDraft = (text: string) => {
    setDraftState(text);
    setDraft(tab.id, text);
  };
  const clearDraft = (text: string) => {
    op.current = undefined;
    if (getDraft(tab.id).trim() === text) changeDraft("");
  };

  // Steering is offered for the CLIs that accept messages mid-turn.
  const steerable =
    chat.supports("steer") &&
    (entry?.cli === "claude" || entry?.cli === "codex");

  // A CLI chat can move to another CLI (it gets the conversation as text);
  // API and CLI chats store different histories, so neither moves to the other kind.
  const threadKind = thread
    ? entries.find((item) => item.instanceId === thread.instanceId)?.kind
    : undefined;
  const pickerEntries = !thread
    ? entries
    : !chat.supports("moveThread")
      ? entries.filter((item) => item.instanceId === thread.instanceId)
      : threadKind === "cli"
        ? entries.filter((item) => item.kind === "cli")
        : entries.filter((item) => item.kind !== "cli");

  async function send(forceQueue = false) {
    const text = draft.trim();
    const ids = attach.items.map((item) => item.id);
    if (isNewCommand(text) && !ids.length) {
      op.current = undefined;
      changeDraft("");
      return newChat();
    }
    if (
      (!text && !ids.length) ||
      attach.importing ||
      sending ||
      !entry?.available
    )
      return;
    if (running && view && thread) {
      if (steerable && !forceQueue && text && !ids.length) {
        if (steering.current) return;
        steering.current = true;
        // Clear first so a second Enter cannot resend it; text typed meanwhile stays.
        op.current = undefined;
        changeDraft("");
        try {
          await steerThread(thread.threadId, text, chat);
          return;
        } catch (cause) {
          const code = errorMessage(cause);
          if (code === steerUnknown)
            return setError(t("The message may not have reached the agent."));
          if (code !== steerUnsupported) {
            // Definite failure: give the text back without wiping new typing.
            const typed = getDraft(tab.id);
            changeDraft(typed.trim() ? `${text}\n${typed}` : text);
            return setError(code);
          }
          // Unsupported: queue it like any follow-up (the draft is already clear).
          view.enqueue({ id: newId(), text, attachments: [] });
          return;
        } finally {
          steering.current = false;
        }
      }
      // The backend takes one reply at a time; hold this one until it ends.
      view.enqueue({
        id: newId(),
        text,
        attachments: attach.items.filter((item) => ids.includes(item.id)),
      });
      attach.consume(ids);
      op.current = undefined;
      changeDraft("");
      return;
    }
    setError("");
    setRewound(undefined);
    setSending(true);
    try {
      let threadId = tab.threadId;
      let summary = thread;
      if (!threadId) {
        summary = await createThread(
          {
            operationId: operation(
              `create:${entry.instanceId}:${value.model}:${text}:${ids}`,
            ),
            project: projectPath,
            workspaceId,
            instanceId: entry.instanceId,
            model: value.model,
            title: threadTitle(text || attach.items[0].name),
            cwd: entry.kind === "cli" ? projectPath : undefined,
            effort,
          },
          chat,
        );
        // Before the first send: the agent gets exactly the access shown here.
        if (entry.kind === "cli" && permissions !== summary.permissions)
          summary = await updateThread(summary, { permissions }, chat);
        threadId = summary.threadId;
        getThreadView(threadId, chat).seed(summary);
        onChange({ threadId, title: summary.title });
      }
      if (!summary) throw new Error(t("The chat is still loading."));
      const sendView = getThreadView(threadId, chat);
      const revision =
        sendView.state.snapshot?.thread.revision ?? summary.revision;
      await sendView.send({
        operationId: operation(
          `send:${threadId}:${entry.instanceId}:${value.model}:${text}:${ids}`,
        ),
        expectedRevision: revision,
        instanceId: entry.instanceId,
        model: value.model,
        text,
        attachments: ids,
      });
      attach.consume(ids);
      clearDraft(text);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSending(false);
    }
  }

  // Sends the text of a failed turn again; false while busy so the caller can wait.
  function resend(text: string, files: readonly { id: string }[]) {
    if (
      !view ||
      !thread ||
      running ||
      sending ||
      rewinding ||
      !entry?.available
    )
      return false;
    setError("");
    setRewound(undefined);
    setSending(true);
    // Sent files are bound to their message; resend fresh copies.
    const copies = files.length
      ? copyAttachments(
          thread.threadId,
          files.map((file) => file.id),
          chat,
        )
      : Promise.resolve([]);
    copies
      .then((fresh) =>
        view.send({
          operationId: newId(),
          expectedRevision:
            view.state.snapshot?.thread.revision ?? thread.revision,
          instanceId: entry.instanceId,
          model: value.model,
          text,
          attachments: fresh.map((file) => file.id),
        }),
      )
      .catch((cause) => setError(errorMessage(cause)))
      .finally(() => setSending(false));
    return true;
  }

  // Rewinds before a user message and moves it (text, files) back to the composer.
  async function rewind(messageId: string, restoreFiles: boolean) {
    const item = items.find((entry) => entry.id === messageId);
    if (!view || !thread || !item || running || sending || rewinding) return;
    setError("");
    setRewound(undefined);
    setRewinding(true);
    let copies: Attachment[] = [];
    try {
      // The rewind deletes the originals, so copy them first; a Host rewind returns copies.
      if (item.attachments.length && !chat.key)
        copies = await copyAttachments(
          thread.threadId,
          item.attachments.map((file) => file.id),
          chat,
        );
      const report = await rewindThread(
        {
          threadId: thread.threadId,
          messageId,
          expectedRevision:
            view.state.snapshot?.thread.revision ?? thread.revision,
          restoreFiles,
        },
        chat,
      );
      copies = [...copies, ...(report.attachments ?? [])];
      await view.refresh();
      const typed = getDraft(tab.id);
      if (item.text)
        edit(typed.trim() ? `${typed}\n\n${item.text}` : item.text);
      else setFocusKey((key) => key + 1);
      attach.restore(copies);
      setRewound(report);
    } catch (cause) {
      for (const file of copies)
        void chat
          .invoke("ai_attachment_discard", { id: file.id })
          .catch(() => {});
      setError(errorMessage(cause));
    } finally {
      setRewinding(false);
    }
  }

  // Stable callbacks keep memoized messages from re-rendering on every token.
  const latest = useRef({ resend, view, rewind });
  latest.current = { resend, view, rewind };
  const onRewind = useCallback(
    (messageId: string, restoreFiles: boolean) =>
      void latest.current.rewind(messageId, restoreFiles),
    [],
  );
  const onResend = useCallback(
    (text: string, files: readonly { id: string }[]) =>
      latest.current.resend(text, files),
    [],
  );
  const loadEarlier = useCallback(
    () => void latest.current.view?.loadEarlier(),
    [],
  );

  const draining = useRef(false);
  async function sendQueued() {
    const item = state.queued[0];
    if (!view || !thread || !item || draining.current) return;
    if (!entry?.available) return view.setPaused(true);
    draining.current = true;
    setError("");
    setSending(true);
    try {
      await view.send({
        operationId: item.id,
        expectedRevision:
          view.state.snapshot?.thread.revision ?? thread.revision,
        instanceId: entry.instanceId,
        model: value.model,
        text: item.text,
        attachments: item.attachments.map((file) => file.id),
      });
      view.dequeue(item.id);
    } catch (cause) {
      // Keep the entry at the head and wait for "Send next".
      setError(errorMessage(cause));
      view.setPaused(true);
    } finally {
      draining.current = false;
      setSending(false);
    }
  }
  // Runs on every state change; `decide` makes it idempotent.
  useEffect(() => {
    if (!view || !state.loaded || sending) return;
    const action = decide({
      wasRunning: view.wasRunning,
      running,
      lastState,
      queued: state.queued.length,
      paused: state.paused,
    });
    view.wasRunning = running;
    if (action === "pause") view.setPaused(true);
    else if (action === "send") void sendQueued();
  });
  const editQueued = (id: string) => {
    const item = editable(
      state.queued,
      id,
      !draft.trim() && !attach.items.length,
    );
    if (!item || !view) return;
    view.dequeue(id);
    attach.restore(item.attachments);
    edit(item.text);
  };
  const removeQueued = (id: string) => {
    for (const file of state.queued.find((item) => item.id === id)
      ?.attachments ?? [])
      void chat
        .invoke("ai_attachment_discard", { id: file.id })
        .catch(() => {});
    view?.dequeue(id);
  };

  async function changePermissions(next: Permissions) {
    if (!thread) return setPermissionsChoice(next);
    try {
      await updateThread(thread, { permissions: next }, chat);
      await view?.refresh();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  async function changeEffort(next: string | null) {
    if (!thread) return setEffortChoice(next);
    try {
      await updateThread(thread, { effort: next }, chat);
      await view?.refresh();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }
  // A new model keeps the effort only when it supports it; a new chat re-prefills from the defaults.
  async function changeModel(next: Choice) {
    setChoice(next);
    if (!thread) return setEffortChoice(undefined);
    const nextEntry = entries.find(
      (item) => item.instanceId === next.instanceId,
    );
    if (!thread.effort || !nextEntry?.cli) return;
    const supported = await loadEfforts(nextEntry.cli, next.model, chat);
    if (effortFor(thread.effort, supported) === null) await changeEffort(null);
  }

  const stop = () => void view?.stop();
  const threadId = tab.threadId;
  const respond = useCallback(
    (requestId: string, decision: ApprovalDecision) =>
      threadId
        ? respondToApproval(threadId, requestId, decision, chat)
        : Promise.resolve(),
    [threadId, chat],
  );
  const answer = useCallback(
    (requestId: string, answers: Record<string, string[]> | null) =>
      threadId
        ? answerQuestion(threadId, requestId, answers, chat)
        : Promise.resolve(),
    [threadId, chat],
  );
  const pendingQuestion =
    items
      .filter((item) => item.streaming)
      .flatMap((item) => item.activity)
      .find(isPendingQuestion)?.question ?? null;

  async function commitRename() {
    const title = renaming?.trim();
    setRenaming(undefined);
    if (!title || title === (thread?.title ?? tab.title)) return;
    try {
      if (thread) {
        const next = await renameThread(thread, title, chat);
        void view?.refresh();
        onChange({ title: next.title });
      } else onChange({ title });
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  const openThread = (next: ThreadSummary) => {
    setHistoryOpen(false);
    onChange({ threadId: next.threadId, title: next.title });
  };
  const startNewChat = () => {
    setConfirmNew(false);
    setError("");
    onChange({ threadId: null, title: "New chat" });
  };
  // Leaving a chat that has messages asks first; it stays in this workspace's history.
  const newChat = () =>
    tab.threadId && (state.snapshot?.messages.length ?? 0) > 0
      ? setConfirmNew(true)
      : startNewChat();
  const shownError = error || state.error;
  const title = thread?.title ?? tab.title;
  const fresh = !tab.threadId;
  // The Host starts chats read-only, whatever this device's defaults say.
  const permissions =
    thread?.permissions ??
    permissionsChoice ??
    (chat === localChat ? settings?.defaults.permissions : undefined) ??
    "read-only";

  return (
    <section
      ref={pane}
      className="thread-pane"
      aria-label={title}
      data-thread-tab-id={tab.id}
      onPointerDown={onFocus}
    >
      <header className="thread-header" data-pane-drag-handle>
        {renaming !== undefined ? (
          <input
            className="thread-title-input"
            autoFocus
            value={renaming}
            maxLength={200}
            aria-label={t("Chat title")}
            onChange={(event) => setRenaming(event.target.value)}
            onBlur={() => void commitRename()}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") void commitRename();
              if (event.key === "Escape") setRenaming(undefined);
            }}
          />
        ) : (
          <strong
            className="thread-title"
            title={t("Double-click to rename")}
            onDoubleClick={() => setRenaming(title)}
          >
            {title}
          </strong>
        )}
        <IconButton
          title={t("History")}
          data-menu-trigger
          aria-haspopup="dialog"
          aria-expanded={historyOpen}
          aria-pressed={historyOpen}
          onClick={() => setHistoryOpen((open) => !open)}
        >
          <History size={15} />
        </IconButton>
        <IconButton title={t("New chat")} onClick={newChat}>
          <Plus size={16} />
        </IconButton>
      </header>
      <div className="thread-body">
        <div className="thread-main" data-fresh={fresh || undefined}>
          {tab.threadId && !state.loaded && (
            <p className="thread-empty" role="status">
              {t("Loading chat…")}
            </p>
          )}
          {state.missing && (
            <div className="thread-empty" role="status">
              <p>{t("This thread was deleted.")}</p>
              <button type="button" className="button" onClick={newChat}>
                {t("New chat")}
              </button>
            </div>
          )}
          {!state.missing && fresh && !items.length && (
            <div className="thread-empty">
              <LomiSymbol size={28} />
              <p className="thread-empty-title">{t("What are we building?")}</p>
            </div>
          )}
          {!state.missing && (!!items.length || !fresh) && (
            <ThreadMessages
              items={items}
              threadId={tab.threadId}
              cwd={state.snapshot?.thread.cwd ?? projectPath}
              provider={
                entries.find((item) => item.instanceId === thread?.instanceId)
                  ?.label ?? ""
              }
              hasMore={!!state.snapshot?.hasMore}
              loadingEarlier={state.loadingEarlier}
              onLoadEarlier={loadEarlier}
              lock={running ? "running" : sending || rewinding ? "busy" : null}
              onRewind={chat.supports("rewind") ? onRewind : undefined}
              onResend={onResend}
              onRespond={respond}
            />
          )}
          <div className="thread-dock">
            {blockReason && !state.missing && (
              <div className="thread-notice" role="status">
                {blockReason}
              </div>
            )}
            {shownError && (
              <div className="thread-notice" role="alert">
                {shownError}
              </div>
            )}
            {rewound && rewound.skipped.length > 0 && (
              <div className="thread-notice" role="status">
                {tp(
                  rewound.skipped.length,
                  "{count} file was not restored because it changed since.",
                  "{count} files were not restored because they changed since.",
                )}
              </div>
            )}
            {rewound?.context === "replay" && (
              <div className="thread-notice" role="status">
                {t(
                  "This agent can't rewind its own session, so the earlier conversation will be sent with your next message.",
                )}
              </div>
            )}
            {state.queued.length > 0 && (
              <div
                className="thread-queue"
                role="region"
                aria-label={t("Queued messages")}
              >
                {state.paused && (
                  <div className="thread-queue-paused" role="status">
                    <span>{t("Queue paused")}</span>
                    <button
                      type="button"
                      className="button"
                      disabled={running || sending}
                      onClick={() => view?.setPaused(false)}
                    >
                      {t("Send next")}
                    </button>
                  </div>
                )}
                <ul>
                  {state.queued.map((item) => {
                    const files = item.attachments.length;
                    const composerEmpty = !draft.trim() && !attach.items.length;
                    return (
                      <li key={item.id} className="thread-queue-item">
                        <span
                          id={`${queueId}-${item.id}`}
                          className="thread-queue-text"
                        >
                          {item.text || item.attachments[0]?.name}
                        </span>
                        {files > 0 && (
                          <span className="thread-queue-files">
                            {tp(files, "{count} file", "{count} files")}
                          </span>
                        )}
                        <IconButton
                          title={
                            composerEmpty
                              ? t("Edit")
                              : t(
                                  "Clear the message field to edit this message.",
                                )
                          }
                          aria-describedby={`${queueId}-${item.id}`}
                          disabled={!composerEmpty}
                          onClick={() => editQueued(item.id)}
                        >
                          <Pencil size={13} />
                        </IconButton>
                        <IconButton
                          title={t("Remove")}
                          aria-describedby={`${queueId}-${item.id}`}
                          onClick={() => removeQueued(item.id)}
                        >
                          <Trash2 size={13} />
                        </IconButton>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {!state.missing && (
              <ThreadComposer
                value={draft}
                onChange={changeDraft}
                onSend={(queue) => void send(queue)}
                onStop={stop}
                running={running}
                disabled={
                  sending ||
                  !entry?.available ||
                  !value.model.trim() ||
                  (tab.threadId !== null && !state.loaded)
                }
                sendKey={settings?.behavior.sendKey ?? "enter"}
                placeholder={
                  running
                    ? t("Write a follow-up…")
                    : !entry
                      ? t("Message")
                      : entry.kind !== "cli" || !chat.supports("commands")
                        ? t("Ask {agent}", { agent: entry.label })
                        : tab.threadId && chat.supports("mentions")
                          ? t("Ask {agent} · @ for files, / for commands", {
                              agent: entry.label,
                            })
                          : t("Ask {agent} · / for commands", {
                              agent: entry.label,
                            })
                }
                focusKey={focusKey || undefined}
                lastUserText={
                  items
                    .filter((item) => item.role === "user" && item.text)
                    .at(-1)?.text
                }
                attachments={attach.items}
                importing={attach.importing}
                attachmentError={attach.error}
                onPick={() => void attach.pick()}
                onPasteImages={(files) => void attach.importImages(files)}
                onRemoveAttachment={attach.remove}
                mentionThreadId={
                  threadKind === "cli" && chat.supports("mentions")
                    ? tab.threadId
                    : null
                }
                commandSource={
                  (thread ? threadKind : entry?.kind) === "cli" &&
                  chat.supports("commands")
                    ? {
                        threadId: tab.threadId,
                        instanceId: thread?.instanceId ?? value.instanceId,
                        project: projectPath,
                      }
                    : null
                }
                commandsKey={`${items.length}:${running}`}
                question={pendingQuestion}
                onAnswer={answer}
                picker={
                  <ProviderModelPicker
                    entries={pickerEntries}
                    value={value}
                    onChange={(next) => void changeModel(next)}
                    disabled={running || sending}
                  />
                }
                permissions={
                  (thread ?? entry)?.kind === "cli" ? (
                    <ThreadPermissions
                      value={permissions}
                      disabled={running || sending}
                      onChange={(next) => void changePermissions(next)}
                    />
                  ) : undefined
                }
                effort={
                  <EffortSelect
                    className="thread-effort"
                    efforts={efforts}
                    value={effort}
                    disabled={running || sending}
                    onChange={(next) => void changeEffort(next)}
                  />
                }
              />
            )}
          </div>
          {fresh && (
            <RecentChats
              project={projectPath}
              workspaceId={workspaceId}
              entries={entries}
              onOpen={openThread}
            />
          )}
        </div>
      </div>
      {historyOpen && (
        <ThreadHistory
          project={projectPath}
          workspaceId={workspaceId}
          activeId={tab.threadId}
          entries={entries}
          onOpen={openThread}
          onRenamed={(next) => {
            if (next.threadId === tab.threadId) onChange({ title: next.title });
          }}
          onDeleted={(id) => {
            if (id === tab.threadId) startNewChat();
          }}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      {dragging && (
        <div className="thread-drop" aria-hidden="true">
          {t("Drop files to attach")}
        </div>
      )}
      {confirmNew && (
        <Modal
          title={t("Start a new chat?")}
          onClose={() => setConfirmNew(false)}
        >
          <div className="dialog-form dialog-layout">
            <div className="dialog-content">
              <p>{t("The current chat stays in this workspace's history.")}</p>
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="button"
                onClick={() => setConfirmNew(false)}
              >
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="button button-primary"
                autoFocus
                onClick={startNewChat}
              >
                {t("New chat")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
