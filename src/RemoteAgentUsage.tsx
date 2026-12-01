import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AgentUsageBar } from "./AgentUsage";
import type { AgentUsageEntry, AgentUsageTarget } from "./agent-usage";
import { hostUsage, type HostUsageReport } from "./remote-agent-usage";
import { t } from "./i18n";
import type { HostTunnel } from "../../remote-web/src/core/tunnel";
import type { WorkspaceContext } from "../../remote-web/src/explorer";
import { rpcParams } from "../../remote-web/src/core/workbench-actions";

export interface HostUsageSource {
  tunnel: HostTunnel;
  workspaceId: string;
  context: WorkspaceContext;
  hostName: string | undefined;
}

const pollMs = 15_000;

/**
 * The titlebar usage bar of a remote workspace: the Host's CLI quota (`cli.usage`) for
 * the CLIs in the workspace's Host terminals, its running chat turns and the chat panes
 * open here (`chatClis`), polled while the window is visible.
 */
export function useHostAgentUsage(
  source: HostUsageSource | undefined,
  chatClis: readonly string[],
): { bar: ReactNode; entries: AgentUsageEntry[]; now: number } {
  const [usage, setUsage] = useState<{
    targets: AgentUsageTarget[];
    entries: AgentUsageEntry[];
  }>({ targets: [], entries: [] });
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now());
  const latest = useRef({ source, chatClis });
  latest.current = { source, chatClis };
  const busy = useRef(false);
  const key = source ? `${source.workspaceId}` : "";
  const clisKey = chatClis.join(",");

  const refresh = useCallback(async () => {
    const { source, chatClis } = latest.current;
    if (!source || busy.current || document.visibilityState !== "visible")
      return;
    busy.current = true;
    try {
      const result = rpcParams(
        await source.tunnel.rpc(
          {
            method: "cli.usage",
            params: { context: source.context, clis: [...chatClis] },
          } as never,
          { workspaceId: source.workspaceId, timeoutMs: 15_000 },
        ),
        "cli.usage",
      ) as { reports: HostUsageReport[] };
      // A reply for a workspace no longer shown is dropped.
      if (latest.current.source?.workspaceId !== source.workspaceId) return;
      setUsage(hostUsage(result.reports));
      setFailed(false);
    } catch {
      if (latest.current.source?.workspaceId === source.workspaceId)
        setFailed(true);
    } finally {
      busy.current = false;
      setNow(Date.now());
    }
  }, []);

  useEffect(() => {
    setUsage({ targets: [], entries: [] });
    setFailed(false);
    if (!key) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), pollMs);
    const wake = () => void refresh();
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [key, refresh]);

  // A chat pane opened or switched provider: ask again now, not at the next poll.
  useEffect(() => {
    if (key) void refresh();
  }, [key, clisKey, refresh]);

  if (!source) return { bar: null, entries: [], now };
  const bar = (
    <AgentUsageBar
      host={source.hostName || t("the Host")}
      targets={usage.targets}
      entries={usage.entries}
      requestFailed={failed}
      now={now}
      authorizing={null}
      authorizationError={null}
      onAuthorize={async () => {}}
      onOpen={() => void refresh()}
    />
  );
  return { bar, entries: failed ? [] : usage.entries, now };
}
