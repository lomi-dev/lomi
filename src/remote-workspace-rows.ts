import { t } from "./i18n.ts";
import type { RemoteLogo } from "./remote-logo.ts";

export interface RemoteRow {
  hostId: string;
  /** The partner device's name, shown under the workspace (R8). */
  hostName: string;
  online: boolean;
  pinMismatch: boolean;
  workspaceId: string;
  name: string;
  logo?: RemoteLogo | null;
  /** What this device may do there (`access.changed`); `null` until the Host reports it. */
  capabilities: string[] | null;
  /** Tabs and terminals may be opened, closed and renamed (`terminal.manage`). */
  manage: boolean;
}

interface RowHost {
  id: string;
  name: string | null;
  online: boolean;
  pinMismatch?: boolean;
  access?: { capabilities: string[] } | null;
  workspaces: Array<{
    id: string;
    name: string | null;
    logo?: RemoteLogo | null;
  }>;
}

/** Whether `capabilities` allow `capability`; unknown access hides nothing (the Host enforces). */
export const allows = (capabilities: string[] | null, capability: string) =>
  !capabilities || capabilities.includes(capability);

/** One sidebar row per workspace the paired device shares with this one. */
export const remoteRows = (hosts: RowHost[]): RemoteRow[] =>
  hosts.flatMap((h) => {
    const capabilities = h.access?.capabilities ?? null;
    return h.workspaces.map((w) => ({
      hostId: h.id,
      // Names live in the Host's encrypted directory: unknown until this device first connects.
      hostName: h.name ?? t("Computer {id}", { id: h.id.slice(0, 8) }),
      online: h.online,
      pinMismatch: h.pinMismatch === true,
      workspaceId: w.id,
      name: w.name ?? t("Workspace {id}", { id: w.id.slice(0, 8) }),
      logo: w.logo,
      capabilities,
      manage: allows(capabilities, "terminal.manage"),
    }));
  });

/** Online, pinned Hosts whose names the directory does not have yet (they arrive only through a tunnel). */
export const unnamedHostIds = (hosts: RowHost[]): string[] =>
  hosts
    .filter(
      (h) =>
        h.online &&
        !h.pinMismatch &&
        h.workspaces.length > 0 &&
        (!h.name || h.workspaces.some((w) => !w.name)),
    )
    .map((h) => h.id);
