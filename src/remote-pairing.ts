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
export interface PairCodeInfo {
  code: string;
  /** Decimal milliseconds. */
  expiresAt: string;
  access: PairAccess;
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
    /** Creator: the owner has not confirmed the security code yet; no access is granted. */
    awaitingConfirm?: boolean;
  } | null;
  code: PairCodeInfo | null;
}
export interface PairSnapshot {
  deviceId: string;
  pair: GetPair | null;
  host: PairStatus | null;
  check: string | null;
}
export interface PairCodeCreated {
  code: PairCodeInfo;
  link: string;
  qr: { size: number; path: string };
}

export const remotePairState = () => invoke<PairSnapshot>("remote_pair_state");
export const remotePairCodeCreate = (access: PairAccess, name: string) =>
  invoke<PairCodeCreated>("remote_pair_code_create", { access, name });
export const remotePairCodeCancel = () =>
  invoke<PairStatus>("remote_pair_code_cancel");
export const remotePairAccessSet = (access: PairAccess | null) =>
  invoke<PairStatus>("remote_pair_access_set", { access });
export const remotePairConfirm = (pairId: string) =>
  invoke<PairStatus>("remote_pair_confirm", { pairId });
export const remotePairRedeem = (input: string, name: string) =>
  invoke<{ check: string; partnerName: string }>("remote_pair_redeem", {
    input,
    name,
  });
export const remotePairUnpair = () =>
  invoke<{ revoked: boolean }>("remote_pair_unpair");
export const remoteDeviceDefaultName = () =>
  invoke<string>("remote_device_default_name");
export const remoteDeviceRename = (name: string) =>
  invoke<void>("remote_device_rename", { name });
export const remotePairWatch = () => invoke<void>("remote_pair_watch");
export const remotePairTakeLink = () =>
  invoke<string | null>("remote_pair_take_link");

export const onPairChanged = (
  handler: (status: PairStatus) => void,
): Promise<UnlistenFn> =>
  listen<PairStatus>("remote-pair-changed", (e) => handler(e.payload));
export const onPairLink = (
  handler: (code: string) => void,
): Promise<UnlistenFn> =>
  listen<string>("remote-pair-link", (e) => handler(e.payload));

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
