import { isCliAgent, type AgentUsageEntry } from "./agent-usage.ts";
import { cliStatusNames, type CliAgent } from "./cli-agents.ts";

export type CliActivity = "working" | "attention" | "error";

export type TerminalProgramStatusKind = "permission" | "question" | "auth";

export type TerminalProgramStatus =
  | { state: "clear" }
  | {
      state: "idle" | "working" | "blocked" | "done" | "error";
      app: CliAgent;
      kind?: TerminalProgramStatusKind;
    };

// Title and message are base64 of up to 192 and 2048 bytes.
const maxTerminalProgramStatusLength = 4096;

// Above the 3 minutes Claude usage is cached for, plus one 15 s poll.
export const cliUsageStaleAfterMs = 240_000;

export function aggregateCliActivity(
  activities: Iterable<CliActivity | null | undefined>,
): CliActivity | null {
  let strongest: CliActivity | null = null;
  for (const activity of activities) {
    if (activity === "error") return "error";
    if (activity === "attention") strongest = "attention";
    else if (activity === "working" && strongest === null)
      strongest = "working";
  }
  return strongest;
}

export function usageCliActivity(
  entry: AgentUsageEntry | null | undefined,
  now = Date.now(),
): CliActivity | null {
  if (
    !entry ||
    entry.status !== "ready" ||
    !Number.isFinite(now) ||
    entry.updatedAt === null ||
    !Number.isFinite(entry.updatedAt)
  )
    return null;

  const age = now - entry.updatedAt;
  if (age < 0 || age > cliUsageStaleAfterMs) return null;

  for (const window of entry.windows) {
    if (
      window.resetsAt !== null &&
      (!Number.isFinite(window.resetsAt) || now >= window.resetsAt)
    )
      continue;

    if (
      window.remainingPercent === 0 ||
      (window.used !== null &&
        Number.isFinite(window.used) &&
        window.limit !== null &&
        Number.isFinite(window.limit) &&
        window.limit > 0 &&
        window.used >= window.limit)
    )
      return "error";
  }

  return null;
}

export interface Osc9Progress {
  activity: CliActivity | null;
}

/**
 * Parse an OSC 7501 program status (`state=working:app=codex`), an open protocol
 * any CLI may use. `app` must be a CLI Lomi knows; progress and texts are ignored.
 * As the protocol asks, malformed pairs are skipped and the last value of a key wins.
 */
export function parseTerminalProgramStatus(
  value: string,
): TerminalProgramStatus | null {
  if (!value || value.length > maxTerminalProgramStatusLength) return null;

  const fields = new Map<string, string>();
  for (const field of value.split(":")) {
    const separator = field.indexOf("=");
    if (separator > 0)
      fields.set(
        field.slice(0, separator).trim(),
        field.slice(separator + 1).trim(),
      );
  }
  // Records with an id are sub-tasks; only the root describes the CLI's turn.
  if (fields.get("id")) return null;

  const state = fields.get("state");
  if (state === "clear") return { state };
  const name = fields.get("app") ?? "";
  const app = Object.hasOwn(cliStatusNames, name) ? cliStatusNames[name] : name;
  if (
    (state !== "idle" &&
      state !== "working" &&
      state !== "blocked" &&
      state !== "done" &&
      state !== "error") ||
    !isCliAgent(app)
  )
    return null;

  const kind = fields.get("kind");
  return state === "blocked" &&
    (kind === "permission" || kind === "question" || kind === "auth")
    ? { state, app, kind }
    : { state, app };
}

/** Gemini CLI reports no status but marks its state in the title. */
export function titleProgramStatus(
  title: string,
): TerminalProgramStatus | null {
  switch (/^([✦✋◇])(?:\s|$)/u.exec(title)?.[1]) {
    case "✦":
      return { state: "working", app: "gemini" };
    case "✋":
      return { state: "blocked", app: "gemini", kind: "permission" };
    case "◇":
      return { state: "done", app: "gemini" };
    default:
      return null;
  }
}

/** The notification a CLI's change of status stands for; none for its first report. */
export function programStatusNotification(
  previous: TerminalProgramStatus | null,
  next: TerminalProgramStatus | null,
): "attention" | "finished" | null {
  if (
    !previous ||
    !next ||
    previous.state === "clear" ||
    next.state === "clear" ||
    previous.app !== next.app ||
    previous.state === next.state
  )
    return null;
  if (next.state === "blocked" || next.state === "error") return "attention";
  if (next.state === "done") return "finished";
  // OpenCode ends its turns as idle; for the others that is an interrupted turn.
  return next.state === "idle" &&
    previous.state === "working" &&
    next.app === "opencode"
    ? "finished"
    : null;
}

/** The status, when it was reported by the CLI running in the terminal. */
export function cliProgramStatus(
  status: TerminalProgramStatus | null | undefined,
  cli: string | undefined,
) {
  return status && status.state !== "clear" && status.app === cli
    ? status
    : null;
}

/** Map a verified CLI program status onto the workspace activity indicator. */
export function terminalProgramStatusActivity(
  status: TerminalProgramStatus,
): CliActivity | null {
  if (status.state === "working") return "working";
  if (status.state === "blocked") return "attention";
  if (status.state === "error") return "error";
  return null;
}

function validProgress(value: string | undefined) {
  if (value === undefined || !/^\d{1,3}$/.test(value)) return false;
  const percentage = Number(value);
  return percentage >= 0 && percentage <= 100;
}

/** Parse the OSC 9;4 progress states used by Windows Terminal. */
export function parseOsc9Progress(value: string): Osc9Progress | null {
  const [command, state, progress, ...extra] = value.split(";");
  if (command !== "4" || extra.length) return null;

  if (state === "0")
    return progress === undefined || validProgress(progress)
      ? { activity: null }
      : null;
  if (state === "1")
    return validProgress(progress) ? { activity: "working" } : null;
  if (state === "2")
    return validProgress(progress) ? { activity: "error" } : null;
  if (state === "3")
    return progress === undefined || validProgress(progress)
      ? { activity: "working" }
      : null;
  if (state === "4")
    return validProgress(progress) ? { activity: "attention" } : null;

  return null;
}
