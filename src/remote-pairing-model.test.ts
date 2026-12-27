import assert from "node:assert/strict";
import test from "node:test";
import {
  AREAS,
  KIND_LABELS,
  accessFromAreas,
  accessFromCapabilities,
  areaLevels,
  cleanDeviceName,
  closeCapabilities,
  canRedeem,
  connectStepOnCreated,
  connectStepOnTick,
  redeemedStep,
  errorCode,
  errorKey,
  typedCode,
  formatCountdown,
  normalizeCode,
  pageState,
  partnerOnline,
  presetAccess,
  type ConnectStep,
} from "./remote-pairing-model.ts";
import type {
  GetPair,
  PairMember,
  PairSnapshot,
  PairStatus,
} from "./remote-pairing.ts";

const NOW = 1_000_000_000;
const member = (slot: 1 | 2, kind: PairMember["kind"], extra = {}) =>
  ({
    slot,
    kind,
    name: `n${slot}`,
    deviceId: null,
    hostId: null,
    deviceFingerprint: null,
    hostFingerprint: null,
    lastSeenAt: null,
    ...extra,
  }) as PairMember;
const pair = (
  you: 1 | 2 | null,
  a = member(1, "desktop"),
  b = member(2, "mobile"),
) =>
  ({
    pairId: "p",
    epoch: "1",
    createdAt: "0",
    you,
    members: [a, b],
    access: [],
  }) as GetPair;
const snapshot = (p: GetPair | null, host: PairStatus | null = null) =>
  ({ deviceId: "d", pair: p, host }) as PairSnapshot;
const base = {
  native: true,
  available: true,
  auth: "signed-in" as const,
  hosts: [],
  now: NOW,
};
const hostStatus = (outgoing = presetAccess("work")): PairStatus => ({
  pair: {
    pairId: "p",
    epoch: "1",
    me: { slot: 1, kind: "desktop", name: "n1" },
    partner: { slot: 2, kind: "mobile", name: "n2" },
    outgoing,
    incoming: null,
  },
});

test("page states", () => {
  assert.equal(
    pageState({ ...base, native: false, snapshot: null }).kind,
    "unavailable",
  );
  assert.deepEqual(pageState({ ...base, available: false, snapshot: null }), {
    kind: "unavailable",
    reason: "unconfigured",
  });
  assert.equal(
    pageState({ ...base, auth: "signed-out", snapshot: null }).kind,
    "signed-out",
  );
  assert.equal(
    pageState({ ...base, auth: "checking", snapshot: null }).kind,
    "loading",
  );
  assert.equal(pageState({ ...base, snapshot: null }).kind, "loading");
  assert.equal(pageState({ ...base, snapshot: snapshot(null) }).kind, "none");
  assert.deepEqual(pageState({ ...base, snapshot: snapshot(pair(null)) }), {
    kind: "other",
    names: ["n1", "n2"],
  });
});

test("paired state: partner, sharing", () => {
  const s = pageState({ ...base, snapshot: snapshot(pair(1), hostStatus()) });
  assert.equal(s.kind, "paired");
  if (s.kind !== "paired") return;
  assert.equal(s.partner.name, "n2");
  assert.equal(s.partner.share, "ready");
  assert.equal(s.partner.outgoing?.preset, "work");
  // No Host status: sharing back is disabled.
  const noHost = pageState({ ...base, snapshot: snapshot(pair(1)) });
  assert.ok(noHost.kind === "paired" && noHost.partner.share === "unavailable");
  // A denied switch (PAIR_NOT_TRUSTED) disables it too.
  const denied = pageState({
    ...base,
    snapshot: snapshot(pair(1), hostStatus()),
    shareDenied: true,
  });
  assert.ok(denied.kind === "paired" && denied.partner.share === "unavailable");
  // Partner cannot view (Host) or this device is not a desktop.
  const toHost = pageState({
    ...base,
    snapshot: snapshot(
      pair(1, member(1, "desktop"), member(2, "host")),
      hostStatus(),
    ),
  });
  assert.ok(toHost.kind === "paired" && toHost.partner.share === "hidden");
  const fromPhone = pageState({
    ...base,
    snapshot: snapshot(pair(2, member(1, "desktop"), member(2, "mobile"))),
  });
  assert.ok(
    fromPhone.kind === "paired" && fromPhone.partner.share === "hidden",
  );
});

test("outgoing falls back to the mirror entry", () => {
  const p = pair(1);
  p.access = [
    {
      fromSlot: 2,
      toSlot: 1,
      access: presetAccess("full"),
      version: "1",
      updatedAt: "1",
    },
    {
      fromSlot: 1,
      toSlot: 2,
      access: presetAccess("view"),
      version: "1",
      updatedAt: "1",
    },
  ];
  const s = pageState({ ...base, snapshot: snapshot(p) });
  assert.ok(s.kind === "paired" && s.partner.outgoing?.preset === "view");
});

test("unconfirmed pair: the sharer waits for the viewer", () => {
  const awaiting = hostStatus(null as never);
  awaiting.pair!.awaitingConfirm = true;
  const sharer = pageState({ ...base, snapshot: snapshot(pair(1), awaiting) });
  assert.ok(sharer.kind === "paired" && sharer.partner.awaitingConfirm);
  const confirmed = pageState({
    ...base,
    snapshot: snapshot(pair(1), hostStatus()),
  });
  assert.ok(confirmed.kind === "paired" && !confirmed.partner.awaitingConfirm);
  const viewer = pageState({ ...base, snapshot: snapshot(pair(2)) });
  assert.ok(viewer.kind === "paired" && !viewer.partner.awaitingConfirm);
  // Disconnect: a snapshot without a pair is the "none" state again.
  assert.equal(pageState({ ...base, snapshot: snapshot(null) }).kind, "none");
});

test("viewer dialog: code -> paired, retry, mismatch, expiry", () => {
  const shown: ConnectStep = {
    step: "code",
    display: "K7Q4-M2XD",
    expiresAt: String(NOW + 600_000),
    exchange: 1,
  };
  const created = {
    outcome: "paired" as const,
    pairId: "p",
    partnerName: "n1",
  };
  assert.deepEqual(connectStepOnCreated(shown, created), {
    step: "paired",
    partnerName: "n1",
  });
  // A typo keeps the code on screen for the next attempt.
  assert.deepEqual(
    connectStepOnCreated(shown, {
      outcome: "retry",
      exchange: 2,
      display: "K7Q4-M2XD",
      expiresAt: String(NOW + 600_000),
    }),
    { ...shown, exchange: 2 },
  );
  assert.deepEqual(
    connectStepOnCreated(shown, { outcome: "failed", error: "CODE_MISMATCH" }),
    { step: "mismatch" },
  );
  // Without a shown code (closed or expired dialog) an event changes nothing.
  const expired: ConnectStep = { step: "expired" };
  assert.equal(connectStepOnCreated(expired, created), expired);
  assert.equal(connectStepOnTick(shown, NOW + 1000), shown);
  assert.equal(connectStepOnTick(shown, NOW + 600_000).step, "expired");
  assert.equal(connectStepOnTick(expired, NOW + 600_000), expired);
});

test("sharer dialog: Connect needs a full code; a redeem is confirmed or waits", () => {
  assert.ok(!canRedeem("K7Q4M2X"));
  assert.ok(canRedeem("K7Q4M2XD"));
  assert.equal(redeemedStep({ pair: null }), null);
  assert.deepEqual(redeemedStep(hostStatus()), {
    step: "paired",
    partnerName: "n2",
    pairId: "p",
  });
  const pending = hostStatus();
  pending.pair!.awaitingConfirm = true;
  pending.pair!.outgoing = null;
  assert.deepEqual(redeemedStep(pending), {
    step: "waiting",
    partnerName: "n2",
    pairId: "p",
  });
});

test("redeem errors name the failed code", () => {
  assert.equal(errorCode("INVALID_ARGUMENT"), "INVALID_ARGUMENT");
  assert.equal(errorCode("CANCELLED"), "CANCELLED");
  assert.equal(errorKey("CANCELLED"), "The other device cancelled the code");
});

test("presets and capabilities", () => {
  assert.equal(presetAccess("view").capabilities.length, 5);
  assert.equal(presetAccess("work").capabilities.length, 11);
  assert.equal(presetAccess("full").capabilities.length, 15);
  for (const p of ["view", "work", "full"] as const)
    assert.equal(
      accessFromCapabilities(presetAccess(p).capabilities).preset,
      p,
    );
  assert.equal(
    accessFromCapabilities([...presetAccess("work").capabilities].reverse())
      .preset,
    "work",
  );
  const custom = accessFromCapabilities(["files.write"]);
  assert.equal(custom.preset, "custom");
  assert.deepEqual(custom.capabilities, [
    "workspace.read",
    "files.read",
    "files.write",
  ]);
});

test("dependency closure", () => {
  assert.deepEqual(closeCapabilities(["chat.permissions.full"]), [
    "workspace.read",
    "chat.read",
    "chat.send",
    "chat.permissions.edit",
    "chat.permissions.full",
  ]);
  assert.deepEqual(closeCapabilities(["bogus"]), []);
});

test("areas map to capabilities", () => {
  assert.deepEqual(areaLevels(presetAccess("view")), {
    terminals: "view",
    chat: "view",
    files: "view",
    git: "view",
    workspaces: "off",
  });
  assert.ok(
    Object.values(areaLevels(presetAccess("work"))).every(
      (l) => l === "control",
    ),
  );
  const levels = areaLevels(presetAccess("work"));
  assert.equal(accessFromAreas(levels).preset, "work");
  assert.equal(
    accessFromAreas({ ...levels, workspaces: "off", git: "view" }).preset,
    "custom",
  );
  // Changing one area keeps Full's extras in the areas left on control.
  const full = presetAccess("full");
  const fewer = accessFromAreas(
    { ...areaLevels(full), workspaces: "off" },
    full,
  );
  assert.ok(fewer.capabilities.includes("git.network"));
  assert.ok(fewer.capabilities.includes("chat.permissions.full"));
  assert.ok(!fewer.capabilities.includes("workspace.open"));
  const gitView = accessFromAreas({ ...areaLevels(full), git: "view" }, full);
  assert.ok(!gitView.capabilities.includes("git.network"));
  assert.equal(accessFromAreas(areaLevels(full), full).preset, "full");
  const off = Object.fromEntries(AREAS.map((a) => [a.id, "off"])) as never;
  assert.deepEqual(accessFromAreas(off).capabilities, ["workspace.read"]);
  const view = Object.fromEntries(AREAS.map((a) => [a.id, "view"])) as never;
  assert.equal(accessFromAreas(view).preset, "view");
});

test("code normalization", () => {
  assert.equal(normalizeCode("k7q4-m2xd"), "K7Q4M2XD");
  assert.equal(normalizeCode("O0 Il1 U"), "00111");
  assert.equal(typedCode("k7q4 m2xd"), "K7Q4M2XD");
  assert.equal(typedCode("K7Q4-M2XDZZZ"), "K7Q4M2XD");
});

test("countdown", () => {
  assert.equal(formatCountdown(NOW + 600_000, NOW), "10:00");
  assert.equal(formatCountdown(NOW + 61_001, NOW), "1:02");
  assert.equal(formatCountdown(NOW - 5, NOW), "0:00");
});

test("online rule", () => {
  const m = member(2, "mobile", { lastSeenAt: String(NOW - 60_000) });
  assert.ok(partnerOnline(m, [], NOW));
  assert.ok(
    !partnerOnline({ ...m, lastSeenAt: String(NOW - 121_000) }, [], NOW),
  );
  assert.ok(!partnerOnline({ ...m, lastSeenAt: null }, [], NOW));
  const h = member(2, "host", { hostId: "h1", lastSeenAt: null });
  assert.ok(partnerOnline(h, [{ id: "h1", online: true }], NOW));
  assert.ok(!partnerOnline(h, [{ id: "h1", online: false }], NOW));
});

test("kind labels, names and errors", () => {
  assert.deepEqual(Object.values(KIND_LABELS), [
    "Computer",
    "Lomi Remote Host",
    "Phone",
    "Browser",
  ]);
  assert.equal(cleanDeviceName("  Mac  "), "Mac");
  assert.equal(cleanDeviceName("   "), null);
  assert.equal(cleanDeviceName("a".repeat(41)), null);
  assert.equal(cleanDeviceName("a".repeat(40)), "a".repeat(40));
  assert.equal(cleanDeviceName("a\u0007b"), null);
  for (const bad of [
    "a\u202Eb",
    "a\u200Bb",
    "a\u2028b",
    "a\u2029b",
    "a\uD800b",
  ])
    assert.equal(cleanDeviceName(bad), null, bad);
  assert.equal(errorCode("PAIR_EXISTS"), "PAIR_EXISTS");
  assert.equal(errorCode(new Error("x REMOTE_NOT_READY")), "REMOTE_NOT_READY");
  assert.equal(errorCode("boom"), "");
  // A typo on the sharer asks to type again; a refused code on the viewer needs a new one.
  assert.equal(
    errorKey("INVALID_ARGUMENT"),
    "The code did not match or has expired; check it and try again",
  );
  assert.equal(
    errorKey("CODE_MISMATCH"),
    "The code did not match. Generate a new code.",
  );
  assert.equal(errorKey("boom"), null);
});
