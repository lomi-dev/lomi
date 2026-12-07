import { msg } from "./i18n.ts";
import type {
  PairAccess,
  PairKind,
  PairMember,
  PairSnapshot,
  PairStatus,
  PairCodeCreated,
} from "./remote-pairing.ts";

// Capability sets of the presets (spec pairing.md §6).
const VIEW = [
  "workspace.read",
  "terminal.observe",
  "files.read",
  "git.read",
  "chat.read",
];
const WORK = [
  ...VIEW,
  "terminal.control",
  "terminal.manage",
  "files.write",
  "git.write",
  "chat.send",
  "workspace.open",
];
const FULL = [
  ...WORK,
  "git.network",
  "git.execute",
  "chat.permissions.edit",
  "chat.permissions.full",
];
export const PRESET_CAPABILITIES = { view: VIEW, work: WORK, full: FULL };

const REQUIRES: Record<string, string[]> = {
  "workspace.read": [],
  "terminal.observe": ["workspace.read"],
  "terminal.control": ["workspace.read", "terminal.observe"],
  "terminal.manage": ["workspace.read", "terminal.observe"],
  "files.read": ["workspace.read"],
  "files.write": ["workspace.read", "files.read"],
  "git.read": ["workspace.read"],
  "git.write": ["workspace.read", "git.read"],
  "git.network": ["workspace.read", "git.read"],
  "git.execute": ["workspace.read", "git.read"],
  "chat.read": ["workspace.read"],
  "chat.send": ["workspace.read", "chat.read"],
  "chat.permissions.edit": ["workspace.read", "chat.read", "chat.send"],
  "chat.permissions.full": [
    "workspace.read",
    "chat.read",
    "chat.send",
    "chat.permissions.edit",
  ],
  "workspace.open": ["workspace.read"],
};
const ORDER = Object.keys(REQUIRES);

/** Adds the dependencies of every known capability; unknown names are dropped. */
export function closeCapabilities(capabilities: Iterable<string>): string[] {
  const set = new Set<string>();
  for (const name of capabilities)
    if (name in REQUIRES) {
      set.add(name);
      for (const need of REQUIRES[name]) set.add(need);
    }
  return ORDER.filter((name) => set.has(name));
}

export function accessFromCapabilities(capabilities: string[]): PairAccess {
  const closed = closeCapabilities(capabilities);
  for (const preset of ["view", "work", "full"] as const) {
    const exact = PRESET_CAPABILITIES[preset];
    if (
      exact.length === closed.length &&
      exact.every((name) => closed.includes(name))
    )
      return { preset, capabilities: exact };
  }
  return { preset: "custom", capabilities: closed };
}

export const presetAccess = (preset: "view" | "work" | "full"): PairAccess => ({
  preset,
  capabilities: PRESET_CAPABILITIES[preset],
});

// "Customize": one level per area (01-system.md "Permisje").
export type AreaLevel = "off" | "view" | "control";
export const AREAS = [
  {
    id: "terminals",
    label: msg("Terminals"),
    view: ["terminal.observe"],
    control: ["terminal.control", "terminal.manage"],
  },
  {
    id: "chat",
    label: msg("AI chat"),
    view: ["chat.read"],
    control: ["chat.send"],
    extra: ["chat.permissions.edit", "chat.permissions.full"],
  },
  {
    id: "files",
    label: msg("Files"),
    view: ["files.read"],
    control: ["files.write"],
  },
  {
    id: "git",
    label: msg("Git"),
    view: ["git.read"],
    control: ["git.write"],
    extra: ["git.network", "git.execute"],
  },
  {
    id: "workspaces",
    label: msg("Open workspaces"),
    view: [],
    control: ["workspace.open"],
  },
] as const;
export type AreaId = (typeof AREAS)[number]["id"];

export function areaLevels(access: PairAccess): Record<AreaId, AreaLevel> {
  const has = (names: readonly string[]) =>
    names.every((name) => access.capabilities.includes(name));
  const levels = {} as Record<AreaId, AreaLevel>;
  for (const area of AREAS)
    levels[area.id] = has(area.control)
      ? "control"
      : area.view.length && has(area.view)
        ? "view"
        : "off";
  return levels;
}

/** `base` keeps the Full-only extras (git network, agent permissions) of areas left on control. */
export function accessFromAreas(
  levels: Record<AreaId, AreaLevel>,
  base?: PairAccess,
): PairAccess {
  const names = ["workspace.read"];
  for (const area of AREAS) {
    const level = levels[area.id];
    if (level !== "off") names.push(...area.view);
    if (level === "control") {
      names.push(...area.control);
      if ("extra" in area)
        names.push(...area.extra.filter((n) => base?.capabilities.includes(n)));
    }
  }
  return accessFromCapabilities(names);
}

// Codes (spec pairing.md §5.1, §5.2).
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 8;

export function normalizeCode(text: string): string {
  return [...text.replace(/[-\s]/g, "").toUpperCase()]
    .map((c) => (c === "O" ? "0" : c === "I" || c === "L" ? "1" : c))
    .filter((c) => ALPHABET.includes(c))
    .join("");
}

/** A code or any pasted link form (`...pair#CODE`, `lomi://pair?code=CODE`). */
export function extractCode(text: string): string {
  const link = /[#?&]code=([^&#\s]+)|#([^\s]+)/.exec(text);
  return normalizeCode(link ? (link[1] ?? link[2]) : text).slice(
    0,
    CODE_LENGTH,
  );
}

/** `K7Q4M2XD` -> `K7Q4-M2XD`; also the check value. */
export const formatCode = (code: string) =>
  code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;

export function formatCountdown(expiresAt: string | number, now: number) {
  const seconds = Math.max(0, Math.ceil((Number(expiresAt) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
export const codeExpired = (expiresAt: string | number, now: number) =>
  Number(expiresAt) <= now;

// Device name: 1-40 characters, trimmed, no control characters.
export function cleanDeviceName(name: string): string | null {
  const trimmed = name.trim();
  const length = [...trimmed].length;
  return length >= 1 &&
    length <= 40 &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u.test(trimmed)
    ? trimmed
    : null;
}

export const KIND_LABELS: Record<PairKind, string> = {
  desktop: msg("Computer"),
  host: msg("Lomi Remote Host"),
  mobile: msg("Phone"),
  web: msg("Browser"),
};

const ONLINE_WINDOW_MS = 2 * 60 * 1000;
export function partnerOnline(
  partner: PairMember,
  hosts: { id: string; online: boolean }[],
  now: number,
): boolean {
  if (partner.hostId && hosts.some((h) => h.id === partner.hostId && h.online))
    return true;
  return (
    partner.lastSeenAt !== null &&
    now - Number(partner.lastSeenAt) <= ONLINE_WINDOW_MS
  );
}

// Errors: the native side rejects with a string that contains the code.
const ERROR_TEXT = {
  PAIR_CODE_INVALID: msg("That code is not valid or has expired."),
  PAIR_EXISTS: msg("This account already has a connection."),
  PAIR_KIND_INVALID: msg("This code cannot be used on this device."),
  RESOURCE_EXHAUSTED: msg("Too many attempts. Try again later."),
  CODE_MISMATCH: msg("The code did not match. Check it and try again."),
  PAIR_NOT_TRUSTED: msg(
    "Sharing back needs a connection started from this computer with Connect a device.",
  ),
  HOST_UNAVAILABLE: msg("This computer is not confirmed in the browser yet."),
} as const;
export type PairErrorCode = keyof typeof ERROR_TEXT | "REMOTE_NOT_READY";

export function errorCode(cause: unknown): string {
  const text = typeof cause === "string" ? cause : String(cause);
  return (
    [...Object.keys(ERROR_TEXT), "REMOTE_NOT_READY"].find((code) =>
      text.includes(code),
    ) ?? ""
  );
}
/** English key of the known error, else `null` (show the raw message). */
export const errorKey = (cause: unknown): string | null =>
  ERROR_TEXT[errorCode(cause) as keyof typeof ERROR_TEXT] ?? null;

// Settings page state.
export interface PartnerView {
  name: string;
  kind: PairKind;
  online: boolean;
  check: string;
  outgoing: PairAccess | null;
  pairId: string;
  /** Creator: the owner still has to confirm that the security codes match. */
  awaitingConfirm: boolean;
  /** Redeemer: the creator has not granted any access yet. */
  waiting: boolean;
  /** hidden: this device cannot share; unavailable: no trusted Host link. */
  share: "hidden" | "unavailable" | "ready";
}
export type PageState =
  | { kind: "unavailable"; reason: "desktop-only" | "unconfigured" }
  | { kind: "signed-out" }
  | { kind: "loading" }
  | { kind: "none" }
  | { kind: "paired"; partner: PartnerView }
  | { kind: "other"; names: [string, string] };

export function pageState(input: {
  native: boolean;
  available: boolean;
  auth: "signed-in" | "checking" | "signed-out";
  snapshot: PairSnapshot | null;
  hosts: { id: string; online: boolean }[];
  now: number;
  shareDenied?: boolean;
}): PageState {
  if (!input.native) return { kind: "unavailable", reason: "desktop-only" };
  if (!input.available) return { kind: "unavailable", reason: "unconfigured" };
  if (input.auth === "signed-out") return { kind: "signed-out" };
  const { snapshot } = input;
  if (input.auth === "checking" || !snapshot) return { kind: "loading" };
  const pair = snapshot.pair;
  if (!pair) return { kind: "none" };
  const me = pair.members.find((m) => m.slot === pair.you);
  const partner = pair.members.find((m) => m.slot !== pair.you);
  if (pair.you === null || !me || !partner)
    return {
      kind: "other",
      names: [pair.members[0]?.name ?? "", pair.members[1]?.name ?? ""],
    };
  const outgoing =
    snapshot.host?.pair?.outgoing ??
    pair.access.find((a) => a.fromSlot === pair.you)?.access ??
    null;
  const canShare =
    me.kind === "desktop" &&
    ["desktop", "mobile", "web"].includes(partner.kind);
  return {
    kind: "paired",
    partner: {
      name: partner.name,
      kind: partner.kind,
      online: partnerOnline(partner, input.hosts, input.now),
      check: formatCode(snapshot.host?.pair?.check ?? snapshot.check ?? ""),
      outgoing,
      pairId: pair.pairId,
      awaitingConfirm: snapshot.host?.pair?.awaitingConfirm === true,
      // Epoch 1: the creator's Host has not published any access (pairing.md §7.5).
      waiting: pair.you === 2 && pair.epoch === "1" && pair.access.length === 0,
      share: !canShare
        ? "hidden"
        : !snapshot.host || input.shareDenied
          ? "unavailable"
          : "ready",
    },
  };
}

// "Connect a device" dialog.
export type ConnectStep =
  | { step: "choose" }
  | { step: "creating" }
  | { step: "signin"; userCode: string; verificationUrl: string }
  | { step: "code"; created: PairCodeCreated }
  | { step: "expired" }
  | {
      step: "paired";
      check: string;
      partnerName: string;
      /** Creator only: set while the owner has to confirm the security code. */
      pairId?: string;
    }
  | { step: "dissolved" }
  | { step: "error"; message: string };

/** A pushed Host status moves a shown code to success (pair present) or expiry. */
export function connectStepOnStatus(
  current: ConnectStep,
  status: PairStatus,
  now: number,
): ConnectStep {
  if (current.step === "paired" && current.pairId)
    return !status.pair
      ? { step: "dissolved" }
      : status.pair.awaitingConfirm
        ? current
        : { ...current, pairId: undefined };
  if (current.step !== "code") return current;
  if (status.pair)
    return {
      step: "paired",
      check: formatCode(status.pair.check),
      partnerName: status.pair.partner.name,
      ...(status.pair.awaitingConfirm && { pairId: status.pair.pairId }),
    };
  if (!status.code || codeExpired(current.created.code.expiresAt, now))
    return { step: "expired" };
  return current;
}
