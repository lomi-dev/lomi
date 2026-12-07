import assert from "node:assert/strict";
import test from "node:test";
import { hostCycle, localByCanonicalId } from "./remote-host-cycle.ts";

const pair = (outgoing: boolean) => ({
  pair: {
    me: { name: "a" },
    partner: { name: "b" },
    outgoing: outgoing ? { preset: "p", capabilities: [] } : null,
  },
  code: null,
});

const cases: Array<[string, Parameters<typeof hostCycle>[0], object]> = [
  [
    "signed out with running Host stops",
    {
      signedIn: false,
      status: pair(true),
      wasSharing: true,
      open: ["a"],
      shared: ["a"],
    },
    { sharing: false, stop: true, share: [], unshare: [] },
  ],
  [
    "signed in, Host stopped",
    {
      signedIn: true,
      status: null,
      wasSharing: false,
      open: ["a"],
      shared: [],
    },
    { sharing: false, stop: false, share: [], unshare: [] },
  ],
  [
    "outgoing pair shares and unshares by diff, order kept",
    {
      signedIn: true,
      status: pair(true),
      wasSharing: false,
      open: ["c", "a", "b"],
      shared: ["z", "a", "y"],
    },
    { sharing: true, stop: false, share: ["c", "b"], unshare: ["z", "y"] },
  ],
  [
    "no outgoing after wasSharing stops",
    {
      signedIn: true,
      status: pair(false),
      wasSharing: true,
      open: [],
      shared: [],
    },
    { sharing: false, stop: true, share: [], unshare: [] },
  ],
  [
    "no outgoing after wasSharing keeps Host while a pairing code is open",
    {
      signedIn: true,
      status: { ...pair(false), code: { value: "x" } },
      wasSharing: true,
      open: [],
      shared: [],
    },
    { sharing: false, stop: false, share: [], unshare: [] },
  ],
  [
    "no outgoing without wasSharing leaves Host (Settings started it)",
    {
      signedIn: true,
      status: pair(false),
      wasSharing: false,
      open: [],
      shared: [],
    },
    { sharing: false, stop: false, share: [], unshare: [] },
  ],
  [
    "pair null after wasSharing stops",
    {
      signedIn: true,
      status: { pair: null, code: null },
      wasSharing: true,
      open: [],
      shared: [],
    },
    { sharing: false, stop: true, share: [], unshare: [] },
  ],
  [
    "not sharing: share/unshare empty though lists differ",
    {
      signedIn: true,
      status: pair(false),
      wasSharing: false,
      open: ["a"],
      shared: ["b"],
    },
    { sharing: false, stop: false, share: [], unshare: [] },
  ],
];

for (const [name, input, expected] of cases)
  test(`hostCycle: ${name}`, () =>
    assert.deepEqual(hostCycle(input), expected));

test("a stale binding does not shadow the live alias of a canonical workspace", () => {
  const bindings = [
    { state: "active", workspaceId: "0b90", canonicalWorkspaceId: "d45e" },
    { state: "active", workspaceId: "87fc", canonicalWorkspaceId: "87fc" },
    // Stale: its local workspace was deleted; sorts after the live alias.
    { state: "active", workspaceId: "d45e", canonicalWorkspaceId: "d45e" },
  ];
  const open = ["87fc", "0b90"];
  const byCanonical = localByCanonicalId(bindings, open);
  assert.equal(byCanonical.get("d45e"), "0b90");
  // Both Host workspaces map to open local ids: nothing is unshared, nothing re-shared.
  const cycle = hostCycle({
    signedIn: true,
    status: pair(true),
    wasSharing: true,
    open,
    shared: ["87fc", "d45e"].map((id) => byCanonical.get(id) ?? id),
  });
  assert.deepEqual(cycle.unshare, []);
  assert.deepEqual(cycle.share, []);
});
