import { Channel, invoke } from "@tauri-apps/api/core";
import { mark } from "../../remote-web/src/timing";
import { singleFlight } from "./desktop-remote-account";
import { createDesktopTunnelPort } from "./remote-client";
import { nativeTunnelBackend } from "./remote-client-native";
import {
  NativeCoreClient,
  type NativeCoreDeps,
  type NativeCoreEvent,
} from "./remote-core-native";

const nativeCoreDeps: NativeCoreDeps = {
  async start(onEvent, expectedAccount) {
    const events = new Channel<NativeCoreEvent>();
    events.onmessage = onEvent;
    return invoke<boolean>("remote_v2_core_start", { expectedAccount, events });
  },
  names: (hosts) => invoke("remote_v2_core_names", { hosts }),
  renew: () => invoke("remote_v2_core_renew"),
  wipe: () => invoke("remote_v2_core_wipe"),
  tunnel: createDesktopTunnelPort(nativeTunnelBackend),
  mark,
};

let client: NativeCoreClient | undefined;

/** The webview's one core client: the shared Host list and device tunnels run in Rust. */
export function getCoreClient(): NativeCoreClient {
  return (client ??= new NativeCoreClient(nativeCoreDeps));
}

/** Registers this desktop for Remote access; the session exchange fails with 401 until then. */
export const authorizeRemoteAccess = singleFlight(() =>
  invoke<void>("remote_v2_core_authorize"),
);

/** Opens a shared workspace (on a chat thread, if given) in its own window (same core, its own tunnel). */
export const openRemoteView = (
  hostId: string,
  workspaceId: string,
  threadId?: string,
): Promise<void> =>
  invoke("remote_v2_open_view", { hostId, workspaceId, threadId });
