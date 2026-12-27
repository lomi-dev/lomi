import {
  cliProgramStatus,
  parseOsc9Progress,
  parseTerminalProgramStatus,
  programStatusNotification,
  terminalProgramStatusActivity,
} from "./cli-activity.ts";
import type { CliActivity, TerminalProgramStatus } from "./cli-activity.ts";
import { parseAgentSignal, signalSource } from "./agent-notifications.ts";
import type { AgentSignal } from "./agent-notifications.ts";

/**
 * A Host terminal's CLI as the Host's directory reports it (`DirectoryAgent`): the
 * foreground CLI and the raw OSC reports the Host kept from the PTY output, parsed here
 * by the same parsers as a local terminal's xterm.
 */
export interface RemoteTerminalAgent {
  cli: string | null;
  /** The title starts with a spinner frame. */
  busy: boolean;
  /** The last OSC 7501 body. */
  status: string | null;
  /** The last OSC 9;4 or Lomi OSC 777 body, OSC number first (`9;4;1;50`). */
  signal: string | null;
  signalSeq: number;
  /** Freeform OSC 9 notifications so far. */
  notices: number;
}

/** The CLI's lifecycle status, as `TerminalRuntime` keeps `programStatus`. */
export function remoteProgramStatus(
  agent: RemoteTerminalAgent | null | undefined,
): TerminalProgramStatus | null {
  const status = agent?.status
    ? parseTerminalProgramStatus(agent.status)
    : null;
  return status && status.state !== "clear" ? status : null;
}

const hookReport = (agent: RemoteTerminalAgent | null | undefined) =>
  agent?.signal?.startsWith("777;")
    ? parseAgentSignal(agent.signal.slice(4))
    : null;

/** The Lomi hook signal (OSC 777), as `TerminalRuntime` keeps `agentSignal`. */
export function remoteAgentSignal(
  agent: RemoteTerminalAgent | null | undefined,
): AgentSignal | null {
  return hookReport(agent)?.signal ?? null;
}

/**
 * The CLI icon's activity, by the rules of `TerminalRuntime.getCliActivity`: the CLI's
 * lifecycle status wins, then the last progress or hook signal, then a busy title.
 */
export function remoteCliActivity(
  cli: string,
  agent: RemoteTerminalAgent,
): CliActivity | null {
  const status = cliProgramStatus(remoteProgramStatus(agent), cli);
  if (status) return terminalProgramStatusActivity(status);
  const signal = remoteAgentSignal(agent);
  if (signal) return signal === "finished" ? null : signal;
  const progress = agent.signal?.startsWith("9;")
    ? parseOsc9Progress(agent.signal.slice(2))
    : null;
  return progress?.activity ?? (agent.busy ? "working" : null);
}

/** Notifications the change from `previous` to `next` stands for (none on first sight). */
export function remoteAgentNotifications(
  previous: RemoteTerminalAgent | undefined,
  next: RemoteTerminalAgent,
): Array<{ kind: "attention" | "finished"; source: "claude" | "terminal" }> {
  if (!previous) return [];
  // A CLI that reports its state is not also heard through its notifications.
  const status = cliProgramStatus(remoteProgramStatus(next), next.cli ?? "");
  if (status) {
    const kind = programStatusNotification(
      remoteProgramStatus(previous),
      status,
    );
    return kind ? [{ kind, source: signalSource(status.app) }] : [];
  }
  const out: Array<{
    kind: "attention" | "finished";
    source: "claude" | "terminal";
  }> = [];
  if (next.signalSeq !== previous.signalSeq) {
    const report = hookReport(next);
    if (report && report.signal !== "working")
      out.push({ kind: report.signal, source: signalSource(report.cli) });
  }
  if (next.notices !== previous.notices)
    out.push({ kind: "attention", source: "terminal" });
  return out;
}
