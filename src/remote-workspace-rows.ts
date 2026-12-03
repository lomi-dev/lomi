import { t } from "./i18n.ts";

export interface RemoteRow {
  hostId: string;
  hostName: string;
  online: boolean;
  pinMismatch: boolean;
  workspaceId: string;
  name: string;
}

interface RowHost {
  id: string;
  name: string | null;
  online: boolean;
  pinMismatch?: boolean;
  workspaces: Array<{ id: string; name: string | null }>;
}

/** One sidebar row per workspace shared on the account, across all Hosts. */
export const remoteRows = (hosts: RowHost[]): RemoteRow[] =>
  hosts.flatMap((h) =>
    h.workspaces.map((w) => ({
      hostId: h.id,
      // Names live in the Host's encrypted directory: unknown until this device first connects.
      hostName: h.name ?? t("Computer {id}", { id: h.id.slice(0, 8) }),
      online: h.online,
      pinMismatch: h.pinMismatch === true,
      workspaceId: w.id,
      name: w.name ?? t("Workspace {id}", { id: w.id.slice(0, 8) }),
    })),
  );
