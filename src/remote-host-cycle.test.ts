import assert from "node:assert/strict";
import test from "node:test";
import { hostCycle } from "./remote-host-cycle.ts";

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
