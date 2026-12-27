import { createContext, useContext } from "react";
import { Channel, Resource } from "@tauri-apps/api/core";
import { api } from "./api";

/** Explorer and Source Control features a backend may lack; their controls are hidden. */
export type BackendFeature =
  | "fileWrite"
  | "fileTrash"
  | "fileClipboard"
  | "fileDrag"
  | "contentSearch"
  | "absolutePaths"
  | "terminalHere"
  | "gitWrite"
  | "gitNetwork"
  | "gitPullRebase"
  | "gitForcePush"
  | "gitDiscard"
  | "gitIgnore"
  | "gitFileHistory"
  /** Branches, tags, stashes, remotes and history changes. */
  | "gitManage"
  | "rootChanges";

/**
 * Where the Explorer, Source Control, diff and commit views read and change a workspace.
 * `invoke` takes the native command names and arguments of the local workspace and
 * returns their result shapes, so the views do not depend on the backend.
 */
export interface WorkspaceBackend {
  invoke<T>(command: string, args: Record<string, unknown>): Promise<T>;
  /** Calls `onChange` with the changed directories; resolves with the unwatch call. */
  watch(
    root: string,
    relatives: string[],
    onChange: (directories: string[]) => void,
  ): Promise<() => void>;
  supports(feature: BackendFeature): boolean;
  /** Interval between Source Control status refreshes. */
  gitPollMs: number;
  /** The workspace lives on a Host reached over the tunnel (shown with a globe). */
  remote?: boolean;
}

export const localBackend: WorkspaceBackend = {
  invoke: (command, args) => api(command, args),
  async watch(root, relatives, onChange) {
    const rid = await api<number>("watch_explorer_directories", {
      root,
      relatives,
      onChange: new Channel<string[]>(onChange),
    });
    const watcher = new Resource(rid);
    return () => void watcher.close().catch(() => {});
  },
  supports: () => true,
  gitPollMs: 4000,
};

const BackendContext = createContext<WorkspaceBackend>(localBackend);
export const BackendProvider = BackendContext.Provider;
export const useBackend = () => useContext(BackendContext);

/** Drops hidden (`false`) menu items and the separators they leave doubled or at an edge. */
export function compactMenu<T>(items: (T | null | false)[]): (T | null)[] {
  const kept: (T | null)[] = [];
  for (const item of items) {
    if (item === false) continue;
    if (item === null && (kept.length === 0 || kept.at(-1) === null)) continue;
    kept.push(item);
  }
  if (kept.at(-1) === null) kept.pop();
  return kept;
}
