import {
  Children,
  createContext,
  isValidElement,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode, RefObject } from "react";
import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { emit } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { errorMessage } from "../api";
import { useSystemClock } from "../system-time";
import { msg, useT } from "../i18n";
import { Modal } from "../ui";
import {
  ArrowDown,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  FileDiff,
  FileText,
  Globe,
  Info,
  Layers,
  Lightbulb,
  MessageSquare,
  Pencil,
  Puzzle,
  Search,
  Terminal,
  Undo2,
} from "../icons";
import ResourceIcon from "../ResourceIcon";
import { MessageAttachments } from "./Attachments";
import { useChatBackend } from "./chat-backend";
import { highlightCode, languageName } from "./code-highlight";
import type { HighlightSpan } from "./code-highlight";
import { splitBlocks } from "./markdown-blocks";
import {
  INTERRUPTED_ERROR,
  turnDiff,
  undoTurn,
  undoTurnFiles,
  type ChatItemView,
} from "./thread-runtime";
import { arm, disarm, useAutoResume } from "./auto-resume";
import { parseUnifiedDiff } from "./unified-diff";
import {
  collapseGroup,
  compactNumber,
  formatCountdown,
  isPending,
  isPendingQuestion,
  interleave,
  lineDiff,
  namesItself,
  relativeTitle,
  stepCounts,
} from "./activity";
import type {
  Activity,
  ActivityKind,
  ApprovalDecision,
  Attachment,
  FileChange,
  QuestionItem,
  TurnChanges,
  TurnUndoResult,
  Usage,
} from "./types";

const plugins = [remarkGfm];
/** True while the block being rendered may still grow. */
const StreamingBlock = createContext(false);

function CodeBlock({ children }: { children?: ReactNode }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const code = Children.toArray(children).find(isValidElement) as
    { props: { className?: string; children?: ReactNode } } | undefined;
  const language = /language-([\w-]+)/.exec(code?.props.className ?? "")?.[1];
  const source = String(code?.props.children ?? "").replace(/\n$/, "");
  const streaming = useContext(StreamingBlock);
  const [spans, setSpans] = useState<{
    source: string;
    spans: HighlightSpan[];
  } | null>(null);
  useEffect(() => {
    let stale = false;
    // A growing block is highlighted only once its text stops changing.
    const timer = setTimeout(
      () =>
        void highlightCode(source, language).then((result) => {
          if (!stale && result) setSpans({ source, spans: result });
        }),
      streaming ? 150 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [source, language, streaming]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="thread-code">
      <div className="thread-code-header">
        <span>{language ? languageName(language) : t("Text")}</span>
        <button
          type="button"
          className="thread-code-copy"
          onClick={() =>
            void navigator.clipboard.writeText(source).then(
              () => setCopied(true),
              () => {},
            )
          }
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? t("Copied") : t("Copy")}
        </button>
      </div>
      <pre>
        {spans?.source === source ? (
          <code>
            {spans.spans.map((span, index) => (
              <span key={index} className={span.className}>
                {span.text}
              </span>
            ))}
          </code>
        ) : (
          children
        )}
      </pre>
    </div>
  );
}

const components: Components = {
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  a: ({ href, title, children }) =>
    href && /^https?:\/\//i.test(href) ? (
      <a
        href={href}
        title={title}
        onAuxClick={(event) => event.preventDefault()}
        onClick={(event) => {
          event.preventDefault();
          void openUrl(href).catch(() => {});
        }}
      >
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  img: ({ alt }) => <span>{alt}</span>,
  table: ({ children }) => (
    <div className="thread-table">
      <table>{children}</table>
    </div>
  ),
};

const Block = memo(function Block({ text }: { text: string }) {
  return (
    <Markdown remarkPlugins={plugins} skipHtml components={components}>
      {text}
    </Markdown>
  );
});

/** Splits at blank lines so only the growing last block re-parses per delta. */
const Markup = memo(function Markup({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  const blocks = splitBlocks(text);
  return blocks.map((block, index) => (
    <StreamingBlock
      key={index}
      value={streaming && index === blocks.length - 1}
    >
      <Block text={block} />
    </StreamingBlock>
  ));
});

const kindIcons: Record<ActivityKind, typeof Terminal> = {
  reasoning: Lightbulb,
  read: FileText,
  edit: Pencil,
  search: Search,
  execute: Terminal,
  fetch: Globe,
  agent: Layers,
  notice: Info,
  question: MessageSquare,
  other: Puzzle,
};

/** Wording of a step: while it runs, and once it is done. */
const stepText: Partial<Record<ActivityKind, [string, string]>> = {
  read: [msg("Reading {target}"), msg("Read {target}")],
  edit: [msg("Editing {target}"), msg("Edited {target}")],
  search: [msg("Searching for {target}"), msg("Searched for {target}")],
  execute: [msg("Running {target}"), msg("Ran {target}")],
  fetch: [msg("Looking up {target}"), msg("Looked up {target}")],
  agent: [msg("Subagent: {target}"), msg("Subagent: {target}")],
};

function StepLabel({ activity, cwd }: { activity: Activity; cwd: string }) {
  const { t } = useT();
  const running = activity.status === "running";
  // Backends send English reasoning titles; the label is always localized.
  if (activity.kind === "reasoning")
    return running ? t("Thinking") : t("Thought");
  const text = stepText[activity.kind]?.[running ? 0 : 1];
  const target = (
    <span
      className="thread-step-target"
      data-code={activity.kind === "execute" || undefined}
    >
      {relativeTitle(activity.title, cwd)}
    </span>
  );
  if (!text || namesItself(activity.title)) return target;
  // Split at the placeholder: every language keeps its own word order.
  const [before, after] = t(text, { target: "\n" }).split("\n");
  return (
    <>
      {before}
      {target}
      {after}
    </>
  );
}

const useStepDiff = ({ diff }: Activity) =>
  useMemo(() => (diff ? lineDiff(diff.before, diff.after) : []), [diff]);

function DiffCounts({ added, removed }: { added: number; removed: number }) {
  return (
    <>
      {added > 0 && <span className="thread-turn-add">+{added}</span>}
      {removed > 0 && (
        <span className="thread-turn-del">
          {"\u2212"}
          {removed}
        </span>
      )}
    </>
  );
}

const StepDiffCounts = ({ activity }: { activity: Activity }) => {
  const diff = useStepDiff(activity);
  const added = diff.filter((line) => line.sign === "+").length;
  return <DiffCounts added={added} removed={diff.length - added} />;
};

/** What a step did in full: its change, its command with the output, or its result. */
function StepDetail({ activity }: { activity: Activity }) {
  const { kind, title, detail } = activity;
  const diff = useStepDiff(activity);
  return (
    <>
      {diff.length > 0 && (
        <div className="thread-diff">
          <pre>
            {diff.map((line, index) => (
              <div
                key={index}
                className="thread-diff-line"
                data-sign={line.sign}
              >
                <span className="thread-diff-sign">
                  {line.sign === "-" ? "\u2212" : "+"}
                </span>
                <span>{line.text}</span>
              </div>
            ))}
          </pre>
        </div>
      )}
      {kind === "reasoning" && detail ? (
        <div className="thread-prose thread-thought">
          <Markup text={detail} />
        </div>
      ) : (
        (detail || kind === "execute") && (
          <pre className="thread-activity-detail">
            {kind === "execute" && (
              <span className="thread-command">{title}</span>
            )}
            {detail}
          </pre>
        )
      )}
    </>
  );
}

interface ApprovalContext {
  respond: (requestId: string, decision: ApprovalDecision) => Promise<void>;
  /** requestId of the first pending card; it may take focus on appearing. */
  focusId: string | null;
}
const Approvals = createContext<ApprovalContext>({
  respond: () => Promise.resolve(),
  focusId: null,
});

/** Hands focus back to the composer when a card that held it disappears. */
function useFocusBack(card: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const element = card.current;
    return () => {
      if (!element?.contains(document.activeElement)) return;
      element
        .closest(".thread-pane")
        ?.querySelector<HTMLElement>(".thread-composer .ProseMirror")
        ?.focus();
    };
  }, [card]);
}

function ApprovalCard({ activity, cwd }: { activity: Activity; cwd: string }) {
  const { t } = useT();
  const { respond, focusId } = useContext(Approvals);
  const approval = activity.approval!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const allow = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLLIElement>(null);
  const Icon = kindIcons[activity.kind];
  useEffect(() => {
    if (focusId !== approval.requestId) return;
    const active = document.activeElement;
    // Never steal focus from the composer, other panels or this pane: a
    // pending Enter keypress must not approve a command.
    if (!active || active === document.body) allow.current?.focus();
  }, [focusId, approval.requestId]);
  useFocusBack(card);
  const answer = (decision: ApprovalDecision) => {
    setBusy(true);
    setError("");
    respond(approval.requestId, decision).then(
      () => setBusy(false),
      (cause) => {
        setBusy(false);
        setError(errorMessage(cause));
      },
    );
  };
  return (
    <li
      ref={card}
      className="thread-activity-item thread-approval"
      role="group"
      aria-label={t("Permission request")}
    >
      {activity.kind !== "execute" && (
        <div className="thread-approval-target" title={activity.title}>
          <Icon size={15} aria-hidden="true" />
          <span className="thread-step-target">
            {relativeTitle(activity.title, cwd)}
          </span>
          <StepDiffCounts activity={activity} />
        </div>
      )}
      <StepDetail activity={activity} />
      <div className="thread-approval-bar">
        <span className="thread-live" data-waiting="">
          <span className="thread-live-dot" aria-hidden="true" />
          {activity.kind === "execute"
            ? t("Run this command?")
            : activity.kind === "edit"
              ? t("Edit this file?")
              : t("Allow this step?")}
        </span>
        <div className="thread-approval-actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => answer("deny")}
          >
            {t("Deny")}
          </button>
          {approval.canRemember && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => answer("allow_session")}
            >
              {t("Allow for this session")}
            </button>
          )}
          <button
            ref={allow}
            type="button"
            className="button button-primary"
            disabled={busy}
            onClick={() => answer("allow")}
          >
            {t("Allow")}
          </button>
        </div>
      </div>
      {error && (
        <div className="thread-notice" role="alert">
          {error}
        </div>
      )}
    </li>
  );
}

// Secret answers (passwords) are masked and never echoed back.
const isSecret = (item: QuestionItem) => !!item.secret;

/** Answered, declined or expired question, one compact line per item. */
function QuestionSummary({ activity }: { activity: Activity }) {
  const { t } = useT();
  const question = activity.question!;
  const state =
    question.state === "answered"
      ? t("Answered")
      : question.state === "declined"
        ? t("Declined")
        : t("Expired");
  return (
    <li className="thread-activity-item thread-info-item">
      {question.items.map((item) => (
        <div key={item.id} className="thread-info-row">
          <MessageSquare size={13} aria-hidden="true" />
          <span className="thread-question-asked">{item.question}</span>
          {isSecret(item)
            ? question.state === "answered" && <strong>••••</strong>
            : !!question.answers?.[item.id]?.length && (
                <strong>{question.answers[item.id].join(", ")}</strong>
              )}
        </div>
      ))}
      <div className="thread-info-row">
        <span
          className="thread-approval-state"
          data-state={question.state === "answered" ? undefined : "denied"}
        >
          {state}
        </span>
      </div>
    </li>
  );
}

/** System note (stable machine title) shown as a subtle translated info row. */
function NoticeRow({ activity }: { activity: Activity }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  // A message sent into the running turn reads like a compact user message.
  if (activity.title === "steer")
    return (
      <li className="thread-activity-item thread-steer">
        <span className="thread-steer-label">{t("Sent to the agent")}</span>
        <span className="thread-steer-text">{activity.detail}</span>
      </li>
    );
  const text =
    activity.title === "context_reset"
      ? t(
          "The previous session could not be resumed, so the agent started fresh without earlier context.",
        )
      : activity.title === "resume_failed"
        ? t(
            "The session could not be resumed; your next message starts a new one.",
          )
        : activity.title === "checkpoint_unavailable"
          ? t("Undo is unavailable for this reply.")
          : activity.title === "context_compacted"
            ? t("The conversation context was compacted.")
            : t("Notice");
  return (
    <li className="thread-activity-item thread-info-item">
      <div className="thread-info-row">
        <Info size={13} aria-hidden="true" />
        <span>{text}</span>
        {activity.detail && (
          <button
            type="button"
            className="thread-link"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {t("Details")}
          </button>
        )}
      </div>
      {open && activity.detail && (
        <pre className="thread-activity-detail">{activity.detail}</pre>
      )}
    </li>
  );
}

function ActivityRow({ activity, cwd }: { activity: Activity; cwd: string }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  if (isPending(activity))
    return <ApprovalCard activity={activity} cwd={cwd} />;
  if (activity.kind === "notice") return <NoticeRow activity={activity} />;
  if (activity.question)
    // A pending one is asked in the composer; the live line points to it.
    return isPendingQuestion(activity) ? null : (
      <QuestionSummary activity={activity} />
    );
  const Icon = kindIcons[activity.kind];
  const running = activity.status === "running";
  const failed = activity.status === "failed";
  // The row cuts a long command short, so a command always opens.
  const expandable =
    !!(activity.detail || activity.diff) || activity.kind === "execute";
  const state = activity.approval?.state;
  const settled =
    state === "allowed"
      ? { state, label: t("Allowed") }
      : state === "denied"
        ? { state, label: t("Denied") }
        : state === "expired"
          ? { state, label: t("Expired") }
          : null;
  const content = (
    <>
      <Icon size={14} aria-hidden="true" />
      <span
        className="thread-activity-title"
        data-running={running || undefined}
        title={activity.kind === "reasoning" ? undefined : activity.title}
      >
        <StepLabel activity={activity} cwd={cwd} />
      </span>
      {activity.diff && <StepDiffCounts activity={activity} />}
      {failed ? (
        <span className="thread-step-failed">{t("Failed")}</span>
      ) : (
        <span className="thread-visually-hidden">
          {running ? t("Running") : t("Completed")}
        </span>
      )}
      {settled && (
        <span className="thread-approval-state" data-state={settled.state}>
          {settled.label}
        </span>
      )}
      {expandable && (
        <ChevronRight
          size={12}
          className="thread-activity-chevron"
          aria-hidden="true"
        />
      )}
    </>
  );
  return (
    <li className="thread-activity-item" data-status={activity.status}>
      {expandable ? (
        <button
          type="button"
          className="thread-activity-row"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {content}
        </button>
      ) : (
        <div className="thread-activity-row">{content}</div>
      )}
      {open && (
        <div className="thread-activity-panel">
          <StepDetail activity={activity} />
        </div>
      )}
    </li>
  );
}

function ActivityGroup({
  group,
  cwd,
}: {
  group: readonly Activity[];
  cwd: string;
}) {
  const { t, tp, locale } = useT();
  const [open, setOpen] = useState(false);
  const { collapsed, visible } = collapseGroup(group);
  const summary = stepCounts(collapsed)
    .map(({ kind, count }, index) => {
      const text =
        kind === "read"
          ? tp(count, "Read {count} file", "Read {count} files")
          : kind === "edit"
            ? tp(count, "Edited {count} file", "Edited {count} files")
            : kind === "execute"
              ? tp(count, "Ran {count} command", "Ran {count} commands")
              : kind === "search"
                ? tp(
                    count,
                    "Searched the project",
                    "Searched the project {count} times",
                  )
                : kind === "fetch"
                  ? tp(
                      count,
                      "Looked up {count} page",
                      "Looked up {count} pages",
                    )
                  : kind === "agent"
                    ? tp(
                        count,
                        "Used {count} subagent",
                        "Used {count} subagents",
                      )
                    : tp(count, "Used {count} tool", "Used {count} tools");
      return index
        ? text.charAt(0).toLocaleLowerCase(locale) + text.slice(1)
        : text;
    })
    .join(", ");
  return (
    <ul className="thread-activity">
      {collapsed.length > 0 && (
        <li className="thread-activity-item">
          <button
            type="button"
            className="thread-activity-row"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Check size={14} aria-hidden="true" />
            <span className="thread-activity-title">
              {summary || t("Thought")}
            </span>
            <ChevronRight
              size={12}
              className="thread-activity-chevron"
              aria-hidden="true"
            />
          </button>
          {open && (
            <ul className="thread-activity thread-activity-nested">
              {collapsed.map((activity) => (
                <ActivityRow key={activity.id} activity={activity} cwd={cwd} />
              ))}
            </ul>
          )}
        </li>
      )}
      {visible.map((activity) => (
        <ActivityRow key={activity.id} activity={activity} cwd={cwd} />
      ))}
    </ul>
  );
}

/** Shows that the agent is at work, for how long, or that it waits for the user. */
function LiveStatus({ item }: { item: ChatItemView }) {
  const { t } = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const approving = item.activity.some(isPending);
  const waiting = approving
    ? t("Waiting for your approval")
    : item.activity.some(isPendingQuestion)
      ? t("Waiting for your answer")
      : null;
  return (
    // The approval card shows the same state itself.
    <div
      className={approving ? "thread-visually-hidden" : "thread-live"}
      data-waiting={waiting ? "" : undefined}
    >
      <span className="thread-live-dot" aria-hidden="true" />
      <span role="status">
        {waiting ??
          (item.text || item.activity.length ? t("Working…") : t("Thinking…"))}
      </span>
      {!waiting && (
        <span className="thread-live-time" aria-hidden="true">
          {formatCountdown(now - item.createdMs)}
        </span>
      )}
    </div>
  );
}

function UsageLine({ usage }: { usage: Usage }) {
  const { t, locale } = useT();
  const input = compactNumber(usage.inputTokens, locale);
  const output = compactNumber(usage.outputTokens, locale);
  const label = t("Tokens: input {input}, output {output}", { input, output });
  return (
    <span className="thread-usage" aria-label={label} title={label}>
      {t("{input} in, {output} out", { input, output })}
      {usage.costUsd !== null && ` \u00b7 $${usage.costUsd.toFixed(4)}`}
    </span>
  );
}

const statusLetter = { added: "A", modified: "M", deleted: "D", renamed: "R" };

/** Cached per message and path; the diff of a finished turn does not change. */
const diffCache = new Map<string, string>();
const maxCachedDiffs = 200;

function FileDiffView({
  threadId,
  messageId,
  file,
}: {
  threadId: string;
  messageId: string;
  file: FileChange;
}) {
  const { t } = useT();
  const backend = useChatBackend();
  const key = `${backend.key}\0${threadId}\0${messageId}\0${file.path}`;
  const [text, setText] = useState(diffCache.get(key) ?? null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (text !== null) return;
    let live = true;
    turnDiff(threadId, messageId, file.path, backend)
      .then((value) => {
        if (diffCache.size >= maxCachedDiffs) diffCache.clear();
        diffCache.set(key, value);
        if (live) setText(value);
      })
      .catch((cause) => live && setError(errorMessage(cause)));
    return () => {
      live = false;
    };
  }, [key, text, threadId, messageId, file.path, backend]);
  if (error)
    return (
      <p className="thread-notice" role="alert">
        {error}
      </p>
    );
  if (text === null)
    return (
      <p className="thread-note" role="status">
        {t("Loading diff…")}
      </p>
    );
  const parsed = parseUnifiedDiff(text);
  // Git header lines before the first hunk carry no information here.
  const firstHunk = parsed.findIndex((row) => row.kind === "hunk");
  return (
    <div className="thread-diff thread-turn-diff">
      <pre>
        {parsed.slice(Math.max(firstHunk, 0)).map((row, index) => (
          <div key={index} className="thread-diff-line" data-kind={row.kind}>
            <span className="thread-diff-num" aria-hidden="true">
              {row.oldLine ?? ""}
            </span>
            <span className="thread-diff-num" aria-hidden="true">
              {row.newLine ?? ""}
            </span>
            <span className="thread-diff-sign">
              {row.kind === "add" ? "+" : row.kind === "del" ? "\u2212" : ""}
            </span>
            <span>{row.text}</span>
          </div>
        ))}
      </pre>
    </div>
  );
}

function TurnChangesCard({
  threadId,
  messageId,
  changes,
}: {
  threadId: string;
  messageId: string;
  changes: TurnChanges;
}) {
  const { t, tp } = useT();
  const backend = useChatBackend();
  // A long list stays folded so it does not push the conversation away.
  const [open, setOpen] = useState(changes.files.length <= 5);
  const [shown, setShown] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TurnUndoResult | null>(null);
  const [restored, setRestored] = useState<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState("");
  if (!changes.files.length) return null;
  const isUndone = (file: FileChange) => file.undone || restored.has(file.path);
  const remaining = changes.files.filter((file) => !isUndone(file));
  const additions = changes.files.reduce((sum, f) => sum + f.additions, 0);
  const deletions = changes.files.reduce((sum, f) => sum + f.deletions, 0);
  const openConfirm = () => {
    // Files outside the agent's edit tools may hold the user's own work.
    setPicked(
      new Set(remaining.filter((file) => file.agent).map((file) => file.path)),
    );
    setConfirm(true);
  };
  const undo = async () => {
    setConfirm(false);
    setBusy(true);
    setError("");
    try {
      const all = remaining.every((file) => picked.has(file.path));
      const next = all
        ? await undoTurn(threadId, messageId, backend)
        : await undoTurnFiles(threadId, messageId, [...picked], backend);
      setResult(next);
      setRestored((known) => new Set([...known, ...next.restored]));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className="thread-turn-changes"
      aria-label={t("Changes from this reply")}
    >
      <div className="thread-turn-head">
        <button
          type="button"
          className="thread-turn-toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <FileDiff size={14} aria-hidden="true" />
          <span className="thread-turn-title">
            {tp(
              changes.files.length,
              "{count} file changed",
              "{count} files changed",
            )}
          </span>
          <DiffCounts added={additions} removed={deletions} />
          <ChevronRight
            size={12}
            className="thread-turn-chevron"
            aria-hidden="true"
          />
        </button>
        {changes.undone || !remaining.length ? (
          <span className="thread-note">{t("Changes undone")}</span>
        ) : (
          <button
            type="button"
            className="thread-link"
            disabled={busy}
            onClick={openConfirm}
          >
            <Undo2 size={12} aria-hidden="true" />
            {t("Undo")}
          </button>
        )}
      </div>
      {error && (
        <p className="thread-notice" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="thread-note thread-undo-result" role="status">
          <p>
            <Check size={12} aria-hidden="true" />
            {tp(
              result.restored.length,
              "Restored {count} file",
              "Restored {count} files",
            )}
          </p>
          {result.skipped.length > 0 && (
            <>
              <p>
                {tp(
                  result.skipped.length,
                  "Skipped {count} file changed since this reply:",
                  "Skipped {count} files changed since this reply:",
                )}
              </p>
              <ul className="thread-undo-skipped">
                {result.skipped.map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {open && (
        <ul className="thread-turn-files">
          {changes.files.map((file) => (
            <li key={file.path} data-undone={isUndone(file) || undefined}>
              <button
                type="button"
                className="thread-turn-file"
                aria-expanded={shown === file.path}
                disabled={busy}
                onClick={() => setShown(shown === file.path ? null : file.path)}
              >
                <ResourceIcon path={file.path} size={15} badge />
                <span className="thread-turn-path" title={file.path}>
                  <span className="thread-turn-name">
                    {file.path.slice(file.path.lastIndexOf("/") + 1)}
                  </span>
                  <span className="thread-turn-dir">
                    {file.path.slice(0, file.path.lastIndexOf("/"))}
                  </span>
                </span>
                {isUndone(file) && (
                  <span className="thread-note">{t("Undone")}</span>
                )}
                {file.binary ? (
                  <span className="thread-note">{t("binary")}</span>
                ) : (
                  <DiffCounts added={file.additions} removed={file.deletions} />
                )}
                <span className="thread-turn-status" data-status={file.status}>
                  {statusLetter[file.status]}
                </span>
              </button>
              {shown === file.path && (
                <FileDiffView
                  threadId={threadId}
                  messageId={messageId}
                  file={file}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {confirm && (
        <Modal title={t("Undo changes?")} onClose={() => setConfirm(false)}>
          <div className="dialog-form dialog-layout">
            <div className="dialog-content">
              <p>
                {t(
                  "Choose the files to restore to how they were before this reply. Files edited since then are left as they are.",
                )}
              </p>
              <ul className="thread-undo-pick">
                {changes.files.map((file) => (
                  <li key={file.path} data-undone={isUndone(file) || undefined}>
                    <label>
                      <input
                        type="checkbox"
                        disabled={isUndone(file)}
                        checked={picked.has(file.path)}
                        onChange={(event) =>
                          setPicked((known) => {
                            const next = new Set(known);
                            if (event.target.checked) next.add(file.path);
                            else next.delete(file.path);
                            return next;
                          })
                        }
                      />
                      <span className="thread-turn-path" title={file.path}>
                        {file.path}
                      </span>
                      {isUndone(file) && (
                        <span className="thread-note">{t("Undone")}</span>
                      )}
                    </label>
                    {!file.agent && !isUndone(file) && (
                      <p className="thread-note">
                        {t(
                          "Changed outside the agent's edit tools (by a command or by you)",
                        )}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="button"
                autoFocus
                onClick={() => setConfirm(false)}
              >
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="button button-primary"
                disabled={!picked.size}
                onClick={() => void undo()}
              >
                {t("Undo changes")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}

/** Opens Settings → Chat AI → Providers in the main view. */
const openProviders = () =>
  void emit("settings-page-changed", "chat-providers");

const noFiles: Attachment[] = [];

/** Starts a resend; false while the thread is busy. */
type ResendHandler = (
  text: string,
  files: readonly { id: string }[],
) => boolean;

/** Rewinds the chat to before a user message; the pane moves its text back to the composer. */
type RewindHandler = (messageId: string, restoreFiles: boolean) => void;

/** Failure notice with an action tailored to the error class; the raw error stays in details. */
function ErrorNotice({
  item,
  provider,
  retryable,
  threadId,
  userId,
  locked,
  onRewind,
  onResend,
}: {
  item: ChatItemView;
  provider: string;
  threadId: string | null;
  /** Only the last reply of the thread can be retried. */
  retryable: boolean;
  /** The user message this reply answers. */
  userId: string | null;
  locked: boolean;
  /** Absent when the backend cannot rewind. */
  onRewind?: RewindHandler;
  onResend: ResendHandler;
}) {
  const { t, locale } = useT();
  const armed = useAutoResume(threadId ?? "");
  const auto = armed?.messageId === item.id;
  const [now, setNow] = useState(() => Date.now());
  const retryAt = item.retryAtMs ?? null;
  const edit = retryable && userId && onRewind ? item.resend : null;
  const files = item.resendAttachments ?? noFiles;
  const resend = retryable ? item.resend : null;
  const left = retryAt === null ? 0 : retryAt - now;
  useEffect(() => {
    if (!auto) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [auto]);
  const raw =
    item.error === INTERRUPTED_ERROR
      ? t("The response was interrupted; the partial reply was kept.")
      : item.error!;
  const name = provider || t("the provider");
  let message = raw;
  let action: ReactNode = null;
  switch (item.errorKind) {
    case "auth":
      message = t("Sign in to {provider} to continue.", { provider: name });
      action = (
        <button type="button" className="thread-link" onClick={openProviders}>
          {t("Open provider settings")}
        </button>
      );
      break;
    case "missing_cli":
      message = t("The {cli} CLI was not found.", { cli: name });
      action = (
        <button type="button" className="thread-link" onClick={openProviders}>
          {t("Open provider settings")}
        </button>
      );
      break;
    case "rate_limit":
      message =
        t("Usage limit reached.") +
        (retryAt === null
          ? ""
          : " " +
            t("Resets at {time}", {
              time: new Date(retryAt).toLocaleTimeString(locale, {
                timeStyle: "short",
              }),
            }));
      // Attachments bind to one message, so only a text-only turn resumes unattended.
      if (resend && retryAt !== null && threadId && !files.length)
        action = auto ? (
          <>
            <span aria-live="off">
              {t("Resuming in {time}", { time: formatCountdown(left) })}
            </span>
            <button
              type="button"
              className="thread-link"
              onClick={() => disarm(threadId)}
            >
              {t("Cancel")}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="thread-link"
            onClick={() => {
              setNow(Date.now());
              arm(threadId, {
                messageId: item.id,
                retryAtMs: retryAt,
                text: resend,
              });
            }}
          >
            {t("Resume automatically")}
          </button>
        );
      break;
    case "network":
      message = t("Network error.");
      if (resend)
        action = (
          <button
            type="button"
            className="thread-link"
            onClick={() => onResend(resend, files)}
          >
            {t("Retry")}
          </button>
        );
      break;
    case "context_length":
      message = t(
        "The conversation is too long for this model. Start a new chat or compact it.",
      );
      break;
  }
  const typed = message !== raw;
  return (
    <div className="thread-notice" role="alert">
      <CircleAlert size={14} aria-hidden="true" />
      <span title={raw}>{message}</span>
      {action}
      {edit && (
        <button
          type="button"
          className="thread-link"
          disabled={locked}
          onClick={() => onRewind!(userId!, false)}
        >
          {t("Edit and resend")}
        </button>
      )}
      {typed && (
        <details className="thread-notice-details">
          <summary>
            <ChevronRight size={14} aria-hidden="true" />
            {t("Error details")}
          </summary>
          <pre>{raw}</pre>
        </details>
      )}
    </div>
  );
}

/** Pencil plus confirmation for "Edit from here" on a user message. */
function EditFromHere({
  messageId,
  lock,
  files,
  onRewind,
}: {
  messageId: string;
  lock: "running" | "busy" | null;
  /** Later replies have file changes that are not undone. */
  files: boolean;
  /** Absent when the backend cannot rewind. */
  onRewind?: RewindHandler;
}) {
  const { t } = useT();
  const [confirm, setConfirm] = useState(false);
  const label =
    lock === "running"
      ? t("Stop the reply before editing")
      : t("Edit from here");
  const go = (restoreFiles: boolean) => {
    setConfirm(false);
    onRewind!(messageId, restoreFiles);
  };
  return (
    <>
      <button
        type="button"
        className="thread-msg-copy"
        aria-label={label}
        title={label}
        disabled={!!lock}
        onClick={() => setConfirm(true)}
      >
        <Pencil size={13} />
      </button>
      {confirm && (
        <Modal title={t("Edit from here?")} onClose={() => setConfirm(false)}>
          <div className="dialog-form dialog-layout">
            <div className="dialog-content">
              <p>
                {t(
                  "The chat goes back to before this message. The message and its attachments return to the composer so you can change and resend it. Later messages are removed.",
                )}
              </p>
              {files && (
                <p className="thread-note">
                  {t(
                    "Files changed by later replies are restored; files you changed since are skipped.",
                  )}
                </p>
              )}
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="button"
                onClick={() => setConfirm(false)}
              >
                {t("Cancel")}
              </button>
              <button
                type="button"
                className={files ? "button" : "button button-primary"}
                autoFocus={!files}
                disabled={!!lock}
                onClick={() => go(false)}
              >
                {t("Rewind chat")}
              </button>
              {files && (
                <button
                  type="button"
                  className="button button-primary"
                  autoFocus
                  disabled={!!lock}
                  onClick={() => go(true)}
                >
                  {t("Rewind chat and files")}
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

/** A pasted log must not bury the conversation: long messages open on demand. */
function UserText({ text }: { text: string }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const long = text.length > 1200 || text.split("\n").length > 14;
  return (
    <div className="thread-bubble">
      <div
        className="thread-bubble-text"
        data-clamped={(long && !open) || undefined}
      >
        {text}
      </div>
      {long && (
        <button
          type="button"
          className="thread-link"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? t("Show less") : t("Show more")}
        </button>
      )}
    </div>
  );
}

/** Copy, send time and tokens; the last reply keeps them visible, others show them on hover. */
function MessageMeta({
  createdMs,
  text,
  usage,
  edit,
}: {
  createdMs: number;
  text: string;
  usage?: Usage | null;
  /** Extra actions, shown for user messages. */
  edit?: ReactNode;
}) {
  const { t, locale } = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const clock = useSystemClock();
  const date = new Date(createdMs);
  return (
    <div className="thread-msg-meta">
      {text && (
        <button
          type="button"
          className="thread-msg-copy"
          aria-label={copied ? t("Copied") : t("Copy message")}
          title={copied ? t("Copied") : t("Copy message")}
          onClick={() =>
            void navigator.clipboard.writeText(text).then(
              () => setCopied(true),
              () => {},
            )
          }
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      )}
      {edit}
      <time
        dateTime={date.toISOString()}
        title={date.toLocaleString(locale, {
          dateStyle: "medium",
          timeStyle: "short",
          ...clock,
        })}
      >
        {date.toLocaleTimeString(locale, {
          hour: "numeric",
          minute: "2-digit",
          ...clock,
        })}
      </time>
      {usage && <UsageLine usage={usage} />}
    </div>
  );
}

const Message = memo(function Message({
  item,
  threadId,
  cwd,
  provider,
  retryable,
  userId,
  rewindFiles,
  lock,
  onRewind,
  onResend,
}: {
  item: ChatItemView;
  threadId: string | null;
  cwd: string;
  provider: string;
  retryable: boolean;
  /** For a reply: the user message before it. */
  userId: string | null;
  /** For a user message: later replies have changes that are not undone. */
  rewindFiles: boolean;
  lock: "running" | "busy" | null;
  /** Absent when the backend cannot rewind. */
  onRewind?: RewindHandler;
  onResend: ResendHandler;
}) {
  const { t } = useT();
  if (item.role === "user")
    return (
      <div className="thread-msg thread-msg-user">
        <MessageAttachments attachments={item.attachments} />
        {item.text && <UserText text={item.text} />}
        <MessageMeta
          createdMs={item.createdMs}
          text={item.text}
          edit={
            threadId &&
            onRewind && (
              <EditFromHere
                messageId={item.id}
                lock={lock}
                files={rewindFiles}
                onRewind={onRewind}
              />
            )
          }
        />
      </div>
    );
  const parts = interleave(item.text, item.activity);
  return (
    <div
      className="thread-msg thread-msg-assistant"
      data-streaming={item.streaming || undefined}
    >
      {parts.map((part, index) => {
        if (part.type === "group")
          return (
            <ActivityGroup key={index} group={part.activities} cwd={cwd} />
          );
        if (!part.text.trim()) return null;
        return (
          <div key={index} className="thread-prose">
            <Markup
              text={part.text}
              streaming={item.streaming && index === parts.length - 1}
            />
          </div>
        );
      })}
      {item.streaming && <LiveStatus item={item} />}
      {item.stopped && <p className="thread-note">{t("Stopped.")}</p>}
      {item.error && (
        <ErrorNotice
          item={item}
          provider={provider}
          threadId={threadId}
          retryable={retryable}
          userId={userId}
          locked={!!lock}
          onRewind={onRewind}
          onResend={onResend}
        />
      )}
      {!item.streaming && item.changes && threadId && (
        <TurnChangesCard
          threadId={threadId}
          messageId={item.id}
          changes={item.changes}
        />
      )}
      {!item.streaming && (
        <MessageMeta
          createdMs={item.createdMs}
          text={item.text}
          usage={item.usage}
        />
      )}
    </div>
  );
});

export default function ThreadMessages({
  items,
  threadId,
  cwd,
  provider,
  hasMore,
  loadingEarlier,
  onLoadEarlier,
  lock,
  onRewind,
  onResend,
  onRespond,
}: {
  items: readonly ChatItemView[];
  threadId: string | null;
  cwd: string;
  /** Label of the thread's provider, used in error messages. */
  provider: string;
  hasMore: boolean;
  loadingEarlier: boolean;
  onLoadEarlier: () => void;
  /** Why editing is unavailable: a reply is running, or a send/rewind is in progress. */
  lock: "running" | "busy" | null;
  /** Absent when the backend cannot rewind. */
  onRewind?: RewindHandler;
  onResend: ResendHandler;
  onRespond: ApprovalContext["respond"];
}) {
  const { t } = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  /** Last seen scrollTop: only a move up (the user) unpins, growth below never does. */
  const lastTop = useRef(0);
  /** Scroll geometry captured before older messages are prepended. */
  const anchor = useRef<{ height: number; top: number } | null>(null);
  /** Scrolled up far enough to offer the way back. */
  const [away, setAway] = useState(false);
  const last = items.at(-1);
  const lastReply = items.filter((item) => item.role === "assistant").at(-1);
  const firstId = items[0]?.id;
  // Per item: the user message a reply answers, and whether later replies hold live file changes.
  const links = useMemo(() => {
    const out = items.map(() => ({
      userId: null as string | null,
      files: false,
    }));
    let user: string | null = null;
    items.forEach((item, index) => {
      if (item.role === "user") user = item.id;
      else out[index].userId = user;
    });
    let later = false;
    for (let index = items.length - 1; index >= 0; index--) {
      const { role, changes } = items[index];
      if (role === "user") out[index].files = later;
      else if (
        changes &&
        !changes.undone &&
        changes.files.some((f) => !f.undone)
      )
        later = true;
    }
    return out;
  }, [items]);
  useLayoutEffect(() => {
    pinned.current = true;
    anchor.current = null;
  }, [threadId]);
  const loadEarlier = () => {
    const element = scroller.current;
    if (!element || loadingEarlier) return;
    anchor.current = { height: element.scrollHeight, top: element.scrollTop };
    onLoadEarlier();
  };
  // Keep the viewport on the same message after a page is prepended.
  useLayoutEffect(() => {
    const element = scroller.current;
    const saved = anchor.current;
    if (!element || !saved) return;
    anchor.current = null;
    element.scrollTop = saved.top + element.scrollHeight - saved.height;
  }, [firstId]);
  const focusId =
    items.flatMap((item) => item.activity).find(isPending)?.approval
      ?.requestId ?? null;
  const approvals = useMemo(
    () => ({ respond: onRespond, focusId }),
    [onRespond, focusId],
  );
  const tail = `${last?.text.length}:${last?.activity
    .map(
      (item) =>
        `${item.status}${item.approval?.state ?? ""}${item.question?.state ?? ""}${item.detail?.length ?? 0}`,
    )
    .join()}`;
  // The user's own action (a sent message, an answered question) always
  // brings the view back to the bottom, even after reading further up.
  const lastUserId = items.filter((item) => item.role === "user").at(-1)?.id;
  // Only the latest reply: loading older pages must not move the view.
  const answered = (lastReply?.activity ?? []).filter(
    (item) => item.question && item.question.state !== "pending",
  ).length;
  useLayoutEffect(() => {
    pinned.current = true;
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [lastUserId, answered]);
  // Stop is the user's action too: show the stopped reply's end.
  const stoppedId = lastReply?.stopped ? lastReply.id : null;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!stoppedId || !element) return;
    pinned.current = true;
    element.scrollTop = element.scrollHeight;
  }, [stoppedId]);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [items.length, tail]);
  // Heights also change without new text (highlighting, the composer growing, layout of
  // offscreen messages): keep a pinned view at the bottom whenever anything resizes.
  useEffect(() => {
    const element = scroller.current;
    if (!element || !column.current) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    observer.observe(column.current);
    return () => observer.disconnect();
  }, []);
  const waiting = !!last?.streaming && last.activity.some(isPending);
  return (
    <div className="thread-view">
      <div
        ref={scroller}
        className="thread-scroll"
        onScroll={(event) => {
          const el = event.currentTarget;
          const below = el.scrollHeight - el.scrollTop - el.clientHeight;
          if (below < 48) pinned.current = true;
          else if (el.scrollTop < lastTop.current) pinned.current = false;
          lastTop.current = el.scrollTop;
          setAway(!pinned.current && below > 160);
          if (hasMore && el.scrollTop < 80) loadEarlier();
        }}
      >
        <div ref={column} className="thread-column">
          {hasMore && (
            <button
              type="button"
              className="button thread-earlier"
              disabled={loadingEarlier}
              onClick={loadEarlier}
            >
              {loadingEarlier ? t("Loading…") : t("Load earlier messages")}
            </button>
          )}
          <Approvals.Provider value={approvals}>
            {items.map((item, index) => (
              <Message
                key={item.id}
                item={item}
                threadId={threadId}
                cwd={cwd}
                provider={provider}
                retryable={item.id === lastReply?.id}
                userId={links[index].userId}
                rewindFiles={links[index].files}
                lock={lock}
                onRewind={onRewind}
                onResend={onResend}
              />
            ))}
          </Approvals.Provider>
        </div>
      </div>
      {away && (
        <button
          type="button"
          className="thread-jump"
          aria-label={waiting ? undefined : t("Go to the latest message")}
          title={waiting ? undefined : t("Go to the latest message")}
          onClick={() => {
            const element = scroller.current;
            if (element) element.scrollTop = element.scrollHeight;
          }}
        >
          {waiting && t("Waiting for your approval")}
          <ArrowDown size={15} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
