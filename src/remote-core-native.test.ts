import assert from "node:assert/strict";
import test from "node:test";
import { createDesktopTunnelPort } from "./remote-client.ts";
import {
  hostLabel,
  workspaceLabel,
  NativeCoreClient,
  type NativeCoreDeps,
  type NativeCoreEvent,
  type NativeCoreState,
} from "./remote-core-native.ts";

const host = (online: boolean, epoch = "1") => ({
  id: "h1",
  name: null,
  online,
  accessEpoch: epoch,
  runtimeGeneration: "1",
  workspaces: [],
});
const state = (patch: Partial<NativeCoreState>): NativeCoreState => ({
  status: "session",
  hosts: [],
  fromMemory: false,
  refreshing: false,
  fresh: false,
  degraded: false,
  ...patch,
});

function setup(enabled = true) {
  const calls: string[] = [];
  const marks: string[] = [];
  let emit: (event: NativeCoreEvent) => void = () => {};
  const deps: NativeCoreDeps = {
    start: async (onEvent, account) => {
      calls.push(`start:${account}`);
      emit = onEvent;
      return enabled;
    },
    names: async () => void calls.push("names"),
    renew: async () => void calls.push("renew"),
    wipe: async () => void calls.push("wipe"),
    mark: (name) => void marks.push(name),
  };
  return {
    client: new NativeCoreClient(deps),
    deps,
    calls,
    marks,
    emit: (e: NativeCoreEvent) => emit(e),
  };
}

test("fails closed until Rust speaks and when the core is not configured", async () => {
  const { client } = setup(false);
  assert.equal(client.getState().degraded, true);
  await client.connect("acc");
  assert.equal(client.getState().degraded, true);
  assert.deepEqual(client.getState().hosts, []);
});

test("mirrors Rust state and signals availability changes except for cache snapshots", async () => {
  const { client, emit } = setup();
  let changes = 0;
  client.onAvailabilityChange(() => changes++);
  await client.connect("acc");
  emit({
    type: "state",
    state: state({ status: "cached", fromMemory: true, hosts: [host(true)] }),
  });
  assert.equal(changes, 0);
  emit({ type: "state", state: state({ hosts: [host(false)] }) });
  assert.equal(changes, 1);
  emit({
    type: "state",
    state: state({ hosts: [{ ...host(false), name: "renamed" }] }),
  });
  assert.equal(changes, 1, "names do not change availability");
  assert.equal(client.getState().hosts[0]?.name, "renamed");
});

test("forwards timing marks and asks Rust to renew instead of restarting", async () => {
  const { client, calls, marks, emit } = setup();
  await client.connect("acc");
  await client.connect("acc");
  emit({ type: "mark", name: "link-ready" });
  assert.deepEqual(calls, ["start:acc", "renew"]);
  assert.deepEqual(marks, ["link-ready"]);
});

test("wipe reaches Rust and allows a later start", async () => {
  const { client, calls } = setup();
  await client.connect("acc");
  await client.wipe();
  await client.connect("acc");
  assert.deepEqual(calls, ["start:acc", "wipe", "start:acc"]);
});

test("the tunnel members delegate to the port and fail closed without one", async () => {
  const seen: string[] = [];
  const port = {
    request: async (op: string) => (seen.push(op), true as never),
    onTunnelEvent: () => () => {},
    ensureDevice: async () => ({}),
  };
  const base = setup().deps;
  const withPort = new NativeCoreClient({ ...base, tunnel: port });
  assert.equal(await withPort.acceptHostKey("h", "aaaa"), true);
  assert.deepEqual(seen, ["acceptHostKey"]);
  await assert.rejects(new NativeCoreClient(base).tunnelRequest("tunnelOpen"));
});

test("a control code prompt keeps its time left on the webview clock, so the claim is retried until approval", async () => {
  const frames: Uint8Array[] = [];
  const event = (v: object) => {
    const body = new TextEncoder().encode(JSON.stringify(v));
    const out = new Uint8Array(5 + body.length);
    out[0] = 2;
    out.set(body, 5);
    return out;
  };
  const port = createDesktopTunnelPort({
    async open(_host, onFrame) {
      // The Host asks for the code; the core clock reads 5 s, the webview's far later.
      frames.push(
        event({
          type: "controlPending",
          code: "123456",
          deadline: 5_000,
          deadlineIn: 119_000,
        }),
      );
      for (const f of frames) onFrame(f.buffer as ArrayBuffer);
      return 7;
    },
    op: async () => null,
    send: async () => {},
    directoryDecode: async () => ({}),
    acceptHostKey: async () => {},
  });
  const client = new NativeCoreClient({ ...setup().deps, tunnel: port });
  const seen: Array<{ tunnel: number; deadline: number }> = [];
  client.onTunnelEvent((tunnel, e) => {
    if (e.type === "controlPending")
      seen.push({ tunnel, deadline: e.deadline as number });
  });
  const opened = await client.tunnelRequest<{ tunnel: number }>("tunnelOpen", {
    hostId: "h",
  });
  await new Promise((r) => queueMicrotask(r as () => void));
  assert.equal(opened.tunnel, 7);
  assert.equal(seen.length, 1);
  // The web claim loop stops when `performance.now() > deadline`: that must be a minute away.
  const left = seen[0]!.deadline - performance.now();
  assert.ok(left > 118_000 && left <= 119_000, `time left ${left}`);
});

test("names the tunnel directory reports show at once and until a wipe", async () => {
  const { client, emit } = setup();
  await client.connect("acc");
  const h = {
    ...host(true),
    workspaces: [{ id: "w1", name: null, epoch: "1" }],
  };
  emit({ type: "state", state: state({ hosts: [h] }) });
  assert.equal(hostLabel(client.getState().hosts[0]!), "Computer h1");
  client.noteNames([
    {
      hostId: "h1",
      name: "Linux box",
      workspaces: [{ workspaceId: "w1", name: "lomi-e2e" }],
    },
  ]);
  const named = client.getState().hosts[0]!;
  assert.equal(hostLabel(named), "Linux box");
  assert.equal(workspaceLabel(named.workspaces[0]!), "lomi-e2e");
  // A later Rust state without names keeps them.
  emit({ type: "state", state: state({ hosts: [h] }) });
  assert.equal(hostLabel(client.getState().hosts[0]!), "Linux box");
  await client.wipe();
  emit({ type: "state", state: state({ hosts: [h] }) });
  assert.equal(
    workspaceLabel(client.getState().hosts[0]!.workspaces[0]!),
    "Workspace w1",
  );
});
