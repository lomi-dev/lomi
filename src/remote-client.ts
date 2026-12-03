/**
 * Desktop face of the Remote device tunnel (plan-1.0 P3c). The tunnel runs in Rust
 * (`src-tauri/src/remote_client.rs` over `lomi-remote-core`): the device identity and its
 * seed stay in the OS keychain, and what a tunnel produces arrives here as raw bytes over a
 * Tauri channel (`kind u8 | stream u32 BE | bytes`; 1 = stream message, 2 = JSON event).
 *
 * `createDesktopTunnelPort` has the shape Remote Web's `HostTunnel` (P3b) takes as its
 * port, so the web terminal, explorer and Git panels can run on it unchanged once P3b is
 * merged; until then nothing else in the desktop uses it.
 */
export type TunnelEvent = { type: string; [key: string]: unknown };

export const FRAME_MESSAGE = 1;
export const FRAME_EVENT = 2;
/** A terminal stream message the core already decoded: 3 pad bytes, u32 words, text blob. */
export const FRAME_TERMINAL = 3;

export function decodeFrame(frame: ArrayBuffer | Uint8Array): TunnelEvent {
  const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
  if (bytes.length < 5) throw new Error("BAD_FRAME");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const body = bytes.subarray(5);
  switch (bytes[0]) {
    case FRAME_MESSAGE:
      // The payload is copied: the channel buffer is not ours to keep.
      return {
        type: "message",
        stream: view.getUint32(1),
        bytes: body.slice(),
      };
    case FRAME_TERMINAL: {
      // The words start at byte 8 of the frame: viewed in place unless the frame is misaligned.
      const b =
        bytes.length >= 16 && (bytes.byteOffset + 8) % 4 === 0
          ? bytes
          : bytes.slice();
      const at = b.byteOffset + 8;
      const n = b.length >= 16 ? new Uint32Array(b.buffer, at, 2)[1] + 2 : 0;
      const end = at + n * 4;
      if (n < 2 || end > b.byteOffset + b.byteLength)
        throw new Error("BAD_FRAME");
      const words = new Uint32Array(b.buffer, at, n);
      return {
        type: "terminal",
        stream: view.getUint32(1),
        kind: words[0],
        words,
        blob: new Uint8Array(b.buffer, end, b.byteOffset + b.byteLength - end),
      };
    }
    case FRAME_EVENT: {
      const event = JSON.parse(new TextDecoder().decode(body)) as TunnelEvent;
      // The core's `deadline` runs on its own clock; the tunnel view compares it with
      // `performance.now()`, so rebase the time left (`deadlineIn`) onto that.
      if (typeof event.deadlineIn === "number")
        event.deadline = performance.now() + event.deadlineIn;
      return event;
    }
    default:
      throw new Error("BAD_FRAME");
  }
}

/** What the port needs from Tauri (a fake in tests). */
export interface TunnelBackend {
  open(hostId: string, onFrame: (frame: ArrayBuffer) => void): Promise<number>;
  op(tunnel: number, op: string, args?: object): Promise<number | null>;
  /** `message`: a terminal client message the core encodes (`terminal.encode`); `bytes` are its input. */
  send(
    tunnel: number,
    stream: number,
    bytes: Uint8Array,
    message?: object,
  ): Promise<void>;
  acceptHostKey(hostId: string, fingerprint: string): Promise<void>;
  /** One message of the Host's directory stream, decoded to JSON by the core. */
  directoryDecode(bytes: Uint8Array): Promise<unknown>;
}

export interface DesktopTunnelPort {
  request<T>(op: string, data?: unknown): Promise<T>;
  onTunnelEvent(
    listener: (tunnel: number, event: TunnelEvent) => void,
  ): () => void;
  ensureDevice(): Promise<unknown>;
}

export function createDesktopTunnelPort(
  backend: TunnelBackend,
): DesktopTunnelPort {
  const listeners = new Set<(tunnel: number, event: TunnelEvent) => void>();
  // Frames can arrive before `open` resolves with the handle; they carry it in `tunnel`
  // for events, and messages are queued until it is known.
  const emit = (tunnel: number, event: TunnelEvent) => {
    for (const l of [...listeners]) l(tunnel, event);
  };
  // Tauri rejects with the Rust error string; the web tunnel only reads `Error.message`.
  const asError = (e: unknown) =>
    e instanceof Error
      ? e
      : new Error(typeof e === "string" ? e : "TUNNEL_FAILED");
  const dispatch = async <T>(op: string, data?: unknown): Promise<T> => {
    const d = (data ?? {}) as Record<string, unknown>;
    switch (op) {
      case "tunnelOpen": {
        let handle = 0;
        const early: TunnelEvent[] = [];
        const onFrame = (frame: ArrayBuffer) => {
          const event = decodeFrame(frame);
          if (handle) emit(handle, event);
          else early.push(event);
        };
        handle = await backend.open(String(d.hostId), onFrame);
        // Delivered after the caller has the handle, as the web worker does.
        queueMicrotask(() => {
          for (const e of early.splice(0)) emit(handle, e);
        });
        return { tunnel: handle } as T;
      }
      case "tunnelOp": {
        const tunnel = Number(d.tunnel);
        const name = String(d.op);
        const args = (d.args ?? {}) as { stream?: number };
        if (name === "tunnel.send") {
          await backend.send(
            tunnel,
            Number(args.stream),
            d.bytes as Uint8Array,
          );
          return {} as T;
        }
        const stream = await backend.op(tunnel, name, args);
        return (stream === null ? {} : { stream }) as T;
      }
      case "terminalSend":
        await backend.send(
          Number(d.tunnel),
          Number(d.stream),
          (d.bytes as Uint8Array | undefined) ?? new Uint8Array(),
          (d.message ?? {}) as object,
        );
        return {} as T;
      case "directoryDecode":
        return (await backend.directoryDecode(d.bytes as Uint8Array)) as T;
      case "acceptHostKey":
        await backend.acceptHostKey(String(d.hostId), String(d.fingerprint));
        return true as T;
      default:
        throw new Error("UNKNOWN_OP");
    }
  };
  return {
    onTunnelEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // The device is made and registered by Rust when the tunnel opens.
    ensureDevice: () => Promise.resolve({ registered: true }),
    request: <T>(op: string, data?: unknown): Promise<T> =>
      dispatch<T>(op, data).catch((e) => {
        throw asError(e);
      }),
  };
}
