import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** Wire types of the native `remote_pair_*` commands (spec pairing.md §7.4, §10). */
export type PairKind = "desktop" | "host" | "mobile" | "web";
export type PairPreset = "view" | "work" | "full" | "custom";
export interface PairAccess {
  preset: PairPreset;
  capabilities: string[];
}
export interface PairMember {
  slot: 1 | 2;
  kind: PairKind;
  name: string;
  deviceId: string | null;
  hostId: string | null;
  deviceFingerprint: string | null;
  hostFingerprint: string | null;
  /** Decimal milliseconds. */
  lastSeenAt: string | null;
}
export interface GetPair {
  pairId: string;
  epoch: string;
  createdAt: string;
  /** `null`: the account has this pair but this device is not part of it. */
  you: 1 | 2 | null;
  members: PairMember[];
  access: {
    fromSlot: 1 | 2;
    toSlot: 1 | 2;
    access: PairAccess;
    version: string;
    updatedAt: string;
  }[];
}
export interface PairStatus {
  pair: {
    pairId: string;
    epoch: string;
    me: { slot: number; kind: PairKind; name: string };
    partner: { slot: number; kind: PairKind; name: string };
    outgoing: PairAccess | null;
    incoming: PairAccess | null;
    check: string;
    /** Sharer: the owner has not confirmed the security code yet; no access is granted. */
    awaitingConfirm?: boolean;
  } | null;
}
export interface PairSnapshot {
  deviceId: string;
  pair: GetPair | null;
  host: PairStatus | null;
  check: string | null;
}
/** The code this device shows (viewer); `display` is `XXXX-XXXX`, `expiresAt` decimal milliseconds. */
export interface PairCodeShown {
  display: string;
  expiresAt: string;
}
/** The relay's `pair.created` for the shown code, after the core verified (or refused) it. */
export type PairCreated =
  | { ok: true; pairId: string; check: string; partnerName: string }
  | { ok: false; error: string };

export const remotePairState = () => invoke<PairSnapshot>("remote_pair_state");
export const remotePairCodeNew = (name: string) =>
  invoke<PairCodeShown>("remote_pair_code_new", { name });
export const remotePairCodeCancel = () =>
  invoke<{ cancelled: boolean }>("remote_pair_code_cancel");
export const remotePairAccessSet = (access: PairAccess | null) =>
  invoke<PairStatus>("remote_pair_access_set", { access });
export const remotePairConfirm = (pairId: string) =>
  invoke<PairStatus>("remote_pair_confirm", { pairId });
export const remotePairRedeem = (
  input: string,
  access: PairAccess,
  name: string,
) => invoke<PairStatus>("remote_pair_redeem", { input, access, name });
export const remotePairUnpair = () =>
  invoke<{ revoked: boolean }>("remote_pair_unpair");
export const remoteDeviceDefaultName = () =>
  invoke<string>("remote_device_default_name");
export const remoteDeviceRename = (name: string) =>
  invoke<void>("remote_device_rename", { name });
export const remotePairWatch = () => invoke<void>("remote_pair_watch");

export const onPairChanged = (
  handler: (status: PairStatus) => void,
): Promise<UnlistenFn> =>
  listen<PairStatus>("remote-pair-changed", (e) => handler(e.payload));
export const onPairCreated = (
  handler: (created: PairCreated) => void,
): Promise<UnlistenFn> =>
  listen<PairCreated>("remote-pair-created", (e) => handler(e.payload));

const NAME_KEY = "lomi.remote.deviceName.v1";
export const storedDeviceName = () => {
  try {
    return localStorage.getItem(NAME_KEY);
  } catch {
    return null;
  }
};
export const storeDeviceName = (name: string) => {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // Storage unavailable: the name is still sent to the core.
  }
};
