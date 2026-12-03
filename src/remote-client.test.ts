import assert from "node:assert/strict";
import test from "node:test";
import {
  createDesktopTunnelPort,
  decodeFrame,
  type TunnelBackend,
  type TunnelEvent,
} from "./remote-client.ts";

const frame = (kind: number, stream: number, body: Uint8Array) => {
  const out = new Uint8Array(5 + body.length);
  out[0] = kind;
  new DataView(out.buffer).setUint32(1, stream);
  out.set(body, 5);
  return out;
};
const json = (v: object) => new TextEncoder().encode(JSON.stringify(v));

test("frames decode to stream messages and JSON events", () => {
  const message = decodeFrame(frame(1, 258, new Uint8Array([7, 8])));
  assert.equal(message.type, "message");
  assert.equal(message.stream, 258);
  assert.deepEqual([...(message.bytes as Uint8Array)], [7, 8]);
  const event = decodeFrame(
    frame(2, 0, json({ type: "controlPending", code: "123456" })),
  );
  assert.deepEqual(event, { type: "controlPending", code: "123456" });
  // The core's own clock is rebased onto the webview's.
  const timed = decodeFrame(
    frame(
      2,
      0,
      json({ type: "approvalPending", deadline: 9, deadlineIn: 60_000 }),
    ),
  );
  const left = (timed.deadline as number) - performance.now();
  assert.ok(left > 59_000 && left <= 60_000);
  assert.throws(() => decodeFrame(new Uint8Array([9, 0, 0, 0, 0])));
  assert.throws(() => decodeFrame(new Uint8Array([1, 0])));
});

function setup() {
  const calls: unknown[][] = [];
  let push: (f: ArrayBuffer) => void = () => {};
  const backend: TunnelBackend = {
    async open(hostId, onFrame) {
      calls.push(["open", hostId]);
      push = onFrame;
      // A frame arrives before the handle does.
      onFrame(
        frame(2, 0, json({ type: "tunnelState", state: "handshake" })).buffer,
      );
      return 5;
    },
    async op(tunnel, op, args) {
      calls.push(["op", tunnel, op, args]);
      return op === "tunnel.openStream" ? 3 : null;
    },
    async send(tunnel, stream, bytes, message) {
      calls.push(
        message
          ? ["send", tunnel, stream, [...bytes], message]
          : ["send", tunnel, stream, [...bytes]],
      );
    },
    async directoryDecode(bytes) {
      return { snapshot: { n: bytes.length } };
    },
    async acceptHostKey(hostId, fingerprint) {
      calls.push(["accept", hostId, fingerprint]);
    },
  };
  return {
    port: createDesktopTunnelPort(backend),
    calls,
    push: (f: Uint8Array) => push(f.buffer as ArrayBuffer),
  };
}

test("terminal frames view the decoded words and the blob, aligned or not", () => {
  const words = new Uint32Array([7, 2, 11, 22]);
  const body = new Uint8Array(3 + 16 + 2);
  body.set(new Uint8Array(words.buffer), 3);
  body.set([104, 105], 19);
  const f = frame(3, 9, body);
  for (const pad of [0, 1, 2]) {
    const shifted = new Uint8Array(pad + f.length);
    shifted.set(f, pad);
    const e = decodeFrame(shifted.subarray(pad));
    assert.equal(e.type, "terminal");
    assert.equal(e.stream, 9);
    assert.equal(e.kind, 7);
    assert.deepEqual([...(e.words as Uint32Array)], [...words]);
    assert.equal(new TextDecoder().decode(e.blob as Uint8Array), "hi");
  }
  assert.throws(() => decodeFrame(f.subarray(0, 20)));
});

test("the port opens a tunnel, delivers early and later frames with its handle", async () => {
  const { port, calls, push } = setup();
  const seen: Array<[number, TunnelEvent]> = [];
  port.onTunnelEvent((t, e) => seen.push([t, e]));
  const { tunnel } = await port.request<{ tunnel: number }>("tunnelOpen", {
    hostId: "h",
  });
  assert.equal(tunnel, 5);
  await Promise.resolve();
  push(frame(1, 3, new Uint8Array([65])));
  assert.deepEqual(
    seen.map(([t, e]) => [t, e.type]),
    [
      [5, "tunnelState"],
      [5, "message"],
    ],
  );
  assert.deepEqual(calls[0], ["open", "h"]);
});

test("tunnel ops map to open stream answers and raw sends", async () => {
  const { port, calls } = setup();
  assert.deepEqual(
    await port.request("tunnelOp", {
      tunnel: 5,
      op: "tunnel.openStream",
      args: { kind: "terminal", params: {} },
    }),
    { stream: 3 },
  );
  assert.deepEqual(
    await port.request("tunnelOp", { tunnel: 5, op: "tunnel.close" }),
    {},
  );
  await port.request("tunnelOp", {
    tunnel: 5,
    op: "tunnel.send",
    args: { stream: 3 },
    bytes: new Uint8Array([1, 2]),
  });
  assert.deepEqual(calls.at(-1), ["send", 5, 3, [1, 2]]);
  assert.deepEqual(
    await port.request("directoryDecode", { bytes: new Uint8Array(3) }),
    { snapshot: { n: 3 } },
  );
  await port.request("terminalSend", {
    tunnel: 5,
    stream: 3,
    message: { kind: "claim" },
  });
  assert.deepEqual(calls.at(-1), ["send", 5, 3, [], { kind: "claim" }]);
  assert.equal(
    await port.request("acceptHostKey", { hostId: "h", fingerprint: "aaaa" }),
    true,
  );
  assert.deepEqual(calls.at(-1), ["accept", "h", "aaaa"]);
  await assert.rejects(port.request("nope"));
});

test("a Rust error string reaches the tunnel as an Error with that code", async () => {
  const backend = {
    open: () => Promise.reject("DEVICE_STORE_UNREADABLE"),
  } as unknown as TunnelBackend;
  const port = createDesktopTunnelPort(backend);
  await assert.rejects(
    port.request("tunnelOpen", { hostId: "h" }),
    (e: unknown) =>
      e instanceof Error && e.message === "DEVICE_STORE_UNREADABLE",
  );
});

test("an upload opens a transfer stream, sends chunk bytes unchanged and sees backpressure", async () => {
  const { port, calls } = setup();
  await port.request("tunnelOp", {
    tunnel: 5,
    op: "tunnel.openStream",
    args: { kind: "transfer", params: { requestId: "web-1" } },
  });
  assert.deepEqual(calls.at(-1), [
    "op",
    5,
    "tunnel.openStream",
    { kind: "transfer", params: { requestId: "web-1" } },
  ]);
  // A chunk that is not JSON (0xff is not valid UTF-8) reaches the backend byte for byte.
  await port.request("tunnelOp", {
    tunnel: 5,
    op: "tunnel.send",
    args: { stream: 3 },
    bytes: new Uint8Array([0xff, 0, 7]),
  });
  assert.deepEqual(calls.at(-1), ["send", 5, 3, [0xff, 0, 7]]);
  const full = createDesktopTunnelPort({
    send: () => Promise.reject("backpressure"),
  } as unknown as TunnelBackend);
  await assert.rejects(
    full.request("tunnelOp", {
      tunnel: 5,
      op: "tunnel.send",
      args: { stream: 3 },
      bytes: new Uint8Array(1),
    }),
    /backpressure/,
  );
});
