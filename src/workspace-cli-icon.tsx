import { useMemo, useSyncExternalStore } from "react";
import type { AgentUsageEntry } from "./agent-usage";
import { CliAgentIcon } from "./CliAgentIcon";
import {
  aggregateCliActivity,
  usageCliActivity,
  type CliActivity,
} from "./cli-activity";
import { cliNames, type CliAgent } from "./cli-agents";
import { msg, t, useT } from "./i18n";
import {
  getTerminalAgentStates,
  subscribeTerminalAgentStates,
} from "./terminal-runtime";

export interface CliUsage {
  entries: AgentUsageEntry[];
  now: number;
  failed: boolean;
}

const cliActivityLabels: Record<CliActivity, string> = {
  working: msg("Working"),
  attention: msg("Needs input"),
  error: msg("CLI error or usage limit reached"),
};
export const activityLabel = (activity: CliActivity) =>
  t(cliActivityLabels[activity]);

/** Each terminal pane's CLI activity, keyed by pane id. */
export function useCliActivities(usage?: CliUsage) {
  const agentStates = useSyncExternalStore(
    subscribeTerminalAgentStates,
    getTerminalAgentStates,
  );
  return useMemo(() => {
    const result: Record<string, CliActivity | null> = {};
    for (const [paneId, state] of Object.entries(agentStates)) {
      if (state.cli === "codex") {
        // Account quota windows do not describe the current Codex turn.
        // Its reported lifecycle must remain authoritative for the icon.
        result[paneId] = state.activity;
        continue;
      }
      const entry = usage?.failed
        ? undefined
        : usage?.entries.find(
            (entry) =>
              entry.id === state.sessionId &&
              entry.process.cli === state.cli &&
              entry.process.pid === state.process?.pid,
          );
      result[paneId] = aggregateCliActivity([
        state.activity,
        usageCliActivity(entry ?? null, usage?.now),
      ]);
    }
    return result;
  }, [agentStates, usage?.entries, usage?.now, usage?.failed]);
}

export function WorkspaceCliActivityDot({
  activity,
}: {
  activity: CliActivity;
}) {
  return (
    <span
      className="workspace-cli-activity-dot"
      data-activity={activity}
      aria-hidden="true"
    />
  );
}

export function WorkspaceCliIcon({
  cli,
  activity,
}: {
  cli: CliAgent;
  activity?: CliActivity | null;
}) {
  useT();
  return (
    <span
      className="workspace-cli-icon"
      data-activity={activity ?? undefined}
      title={`${cliNames[cli]}${activity ? ` · ${activityLabel(activity)}` : ""}`}
      aria-hidden="true"
    >
      <CliAgentIcon cli={cli} />
      {activity && <WorkspaceCliActivityDot activity={activity} />}
    </span>
  );
}
