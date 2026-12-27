import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Activity, Server } from "lucide-react";
import { aggregateCliActivity } from "./cli-activity";
import { Badge } from "./FileTypeIcon";
import { Terminal } from "./icons";
import { layoutPanes, tabTitle, type TerminalTab } from "./model";
import {
  getTerminalAgents,
  runningTerminal,
  subscribeTerminalAgents,
  subscribeTerminalLifecycle,
} from "./terminal-runtime";
import { terminalTool, type TerminalTool } from "./terminal-tools";
import {
  activityLabel,
  useCliActivities,
  WorkspaceCliIcon,
  type CliUsage,
} from "./workspace-cli-icon";

const MAX_ICONS = 3;
// Longer than the 1 s process poll: a program must be seen twice, so quick
// commands (ls, git status) do not make the tab jump.
const SETTLE_MS = 1200;

function ToolIcon({ tool }: { tool: TerminalTool }) {
  if (tool.icon === "server") return <Server size={14} aria-hidden="true" />;
  if (tool.icon === "monitor") return <Activity size={14} aria-hidden="true" />;
  if (!tool.icon) return <Terminal size={14} aria-hidden="true" />;
  return <Badge badge={tool.icon} width={14} height={14} />;
}

/** Foreground program by pane id, once it has settled. */
function usePrograms(paneIds: string) {
  const live = useSyncExternalStore(
    useCallback(
      (listener) => {
        let stops: (() => void)[] = [];
        const detach = () => stops.forEach((stop) => stop());
        const attach = () => {
          detach();
          stops = paneIds
            .split("\n")
            .flatMap((id) => runningTerminal(id)?.subscribe(listener) ?? []);
        };
        attach();
        const stop = subscribeTerminalLifecycle(() => {
          attach();
          listener();
        });
        return () => {
          stop();
          detach();
        };
      },
      [paneIds],
    ),
    () =>
      paneIds
        .split("\n")
        .map(
          (id) =>
            `${id} ${runningTerminal(id)?.getSnapshot().foregroundProgram ?? ""}`,
        )
        .join("\n"),
  );
  const [settled, setSettled] = useState(live);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(live), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [live]);
  return new Map(
    settled.split("\n").map((line) => {
      const space = line.indexOf(" ");
      return [line.slice(0, space), line.slice(space + 1)];
    }),
  );
}

/** A terminal tab's icons and name: the tools running in its panes. */
export default function TerminalTabLabel({
  tab,
  usage,
}: {
  tab: TerminalTab;
  usage?: CliUsage;
}) {
  const ids = layoutPanes(tab.layout)
    .filter((pane) => pane.type === "terminal")
    .map((pane) => pane.id);
  const agents = useSyncExternalStore(
    subscribeTerminalAgents,
    getTerminalAgents,
  );
  const activities = useCliActivities(usage);
  const programs = usePrograms(ids.join("\n"));
  const running = ids.flatMap((id) => {
    const tool = terminalTool(agents[id], programs.get(id));
    return tool ? [{ tool, activity: activities[id] }] : [];
  });
  const tools = [
    ...new Map(running.map(({ tool }) => [tool.name, tool])).values(),
  ];
  const title = tabTitle(tab);
  const named = tab.customTitle !== undefined || tab.title !== "Terminal";
  return (
    <span
      className="tab-terminal"
      title={[
        ...(named || !running.length ? [title] : []),
        ...running.map(({ tool, activity }) =>
          activity ? `${tool.name} · ${activityLabel(activity)}` : tool.name,
        ),
      ].join("\n")}
    >
      <span className="tab-tools" aria-hidden="true">
        {tools.length ? (
          tools
            .slice(0, MAX_ICONS)
            .map((tool) =>
              tool.cli ? (
                <WorkspaceCliIcon
                  key={tool.name}
                  cli={tool.cli}
                  activity={aggregateCliActivity(
                    running
                      .filter((entry) => entry.tool.cli === tool.cli)
                      .map((entry) => entry.activity),
                  )}
                />
              ) : (
                <ToolIcon key={tool.name} tool={tool} />
              ),
            )
        ) : (
          <Terminal size={14} />
        )}
        {tools.length > MAX_ICONS && <small>+{tools.length - MAX_ICONS}</small>}
      </span>
      <span className="tab-terminal-name">
        {named || !tools.length
          ? title
          : tools.map((tool) => tool.name).join(", ")}
      </span>
    </span>
  );
}
