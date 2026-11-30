import {
  isCliAgent,
  type AgentUsageEntry,
  type AgentUsageStatus,
  type AgentUsageTarget,
} from "./agent-usage.ts";

/** One `cli.usage` report: a Host CLI session and its account's remaining quota. */
export interface HostUsageReport {
  cli: string;
  accountKey: string | null;
  status: AgentUsageStatus;
  windows: {
    label: string;
    /** Remaining quota in tenths of a percent. */
    remainingPermille: number | null;
    resetsAtMs: string | null;
    windowSeconds: string | null;
  }[];
  updatedMs: string | null;
  retryAtMs: string | null;
  message: string | null;
}

const number = (value: string | null) => {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
};

/**
 * The Host's reports as the targets and entries the local usage bar shows: one
 * target per Host session, keyed by its place in the answer (pid 0: not a local process).
 */
export function hostUsage(reports: readonly HostUsageReport[]): {
  targets: AgentUsageTarget[];
  entries: AgentUsageEntry[];
} {
  const targets: AgentUsageTarget[] = [];
  const entries: AgentUsageEntry[] = [];
  reports.forEach((report, index) => {
    if (!isCliAgent(report.cli)) return;
    const target = {
      id: `host:${index}`,
      process: { cli: report.cli, pid: 0 },
    };
    targets.push(target);
    entries.push({
      ...target,
      accountKey: report.accountKey,
      status: report.status,
      windows: report.windows.map((window) => ({
        label: window.label,
        remainingPercent:
          window.remainingPermille === null
            ? null
            : window.remainingPermille / 10,
        used: null,
        limit: null,
        unit: null,
        resetsAt: number(window.resetsAtMs),
        windowSeconds: number(window.windowSeconds),
      })),
      updatedAt: number(report.updatedMs),
      retryAt: number(report.retryAtMs),
      message: report.message,
      source: null,
    });
  });
  return { targets, entries };
}
