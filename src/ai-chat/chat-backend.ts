import { createContext, useContext } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "../api.ts";
import type { ThreadStatus } from "./types.ts";

/**
 * Chat features a backend may lack; their controls are hidden. A remote (Host) chat
 * lacks only the ones that depend on this machine (see `RemoteChatBackend.supports`).
 */
export type ChatFeature =
  | "rewind"
  | "steer"
  | "commands"
  | "mentions"
  | "fileDrop"
  | "moveThread"
  | "usage"
  | "providerSettings"
  | `permission:${string}`;

export interface ChatChangedPayload {
  scope: string;
  threadId: string | null;
}

/**
 * Where the thread pane reads and runs chats. `invoke` takes the native `ai_*` command
 * names and arguments of the local engine and returns their result shapes; streams are
 * Tauri `Channel`s passed as arguments, so the views do not depend on the backend.
 */
export interface ChatBackend {
  /** Namespaces per-backend caches and thread views; "" is the local engine. */
  readonly key: string;
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  /** `ai-chat-changed` notifications. */
  onChanged(listener: (payload: ChatChangedPayload) => void): () => void;
  /** Keeps the thread's change stream open while a view shows it. */
  watch?(threadId: string): () => void;
  supports(feature: ChatFeature): boolean;
}

const changed = new Set<(payload: ChatChangedPayload) => void>();
let unlisten: Promise<() => void> | undefined;

export const localChat: ChatBackend = {
  key: "",
  invoke: (command, args) => api(command, args),
  /** Shares one ai-chat-changed subscription between all views and lists. */
  onChanged(listener) {
    changed.add(listener);
    unlisten ??= listen<ChatChangedPayload>("ai-chat-changed", (event) => {
      for (const item of changed) item(event.payload);
    });
    return () => {
      changed.delete(listener);
      if (!changed.size && unlisten) {
        void unlisten.then((fn) => fn()).catch(() => {});
        unlisten = undefined;
      }
    };
  },
  supports: () => true,
};

const statusListeners = new Set<(status: ThreadStatus) => void>();
/** Run-state changes of threads of non-local backends (the local engine emits `ai-thread-status`). */
export function onBackendThreadStatus(
  listener: (status: ThreadStatus) => void,
) {
  statusListeners.add(listener);
  return () => void statusListeners.delete(listener);
}
export function publishThreadStatus(status: ThreadStatus) {
  for (const listener of [...statusListeners]) listener(status);
}

const ChatBackendContext = createContext<ChatBackend>(localChat);
export const ChatBackendProvider = ChatBackendContext.Provider;
export const useChatBackend = () => useContext(ChatBackendContext);
