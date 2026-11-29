import { Channel, invoke } from "@tauri-apps/api/core";
import type { TunnelBackend } from "./remote-client";

/** The Tauri commands of `remote_client_*` (src-tauri/src/remote_core/mod.rs). */
export const nativeTunnelBackend: TunnelBackend = {
  open(hostId, onFrame) {
    // A raw-bytes channel: terminal output never goes through JSON.
    const events = new Channel<ArrayBuffer>();
    events.onmessage = onFrame;
    return invoke<number>("remote_client_open", { hostId, events });
  },
  op: (tunnel, op, args) =>
    invoke<number | null>("remote_client_op", { tunnel, op, args }),
  send: (tunnel, stream, bytes, message) =>
    invoke("remote_client_send", bytes, {
      headers: {
        tunnel: String(tunnel),
        stream: String(stream),
        ...(message && { message: JSON.stringify(message) }),
      },
    }),
  directoryDecode: (bytes) => invoke("remote_client_directory_decode", bytes),
  acceptHostKey: (hostId, fingerprint) =>
    invoke("remote_client_accept_host_key", { hostId, fingerprint }),
};
