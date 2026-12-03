import { invoke } from "@tauri-apps/api/core";
import { t } from "./i18n.ts";

/** Wire shapes of `LocalDevices` (lomi-remote-protocol `ipc.rs`); counters are decimal strings. */
export type DeviceMode = "auto" | "confirm";
export interface DeviceGrant {
  name: string;
  kind: string;
  fingerprint: string;
  level: "read" | "control";
  grantedAt: string;
  serverConfirmedAt: string;
  valid: boolean;
}
export interface DeviceApproval {
  circuit: string;
  deviceName: string;
  fingerprint: string;
  reason: "newDevice" | "control";
  at: string;
}
export interface HostDevices {
  mode: DeviceMode;
  grants: DeviceGrant[];
  pending: DeviceApproval[];
}

export const hostDevices = {
  list: () => invoke<HostDevices>("host_devices_list"),
  approve: (code: string) =>
    invoke<HostDevices>("host_devices_approve", { code }),
  deny: (circuit: string) =>
    invoke<HostDevices>("host_devices_deny", { circuit }),
  revoke: (fingerprint: string) =>
    invoke<HostDevices>("host_devices_revoke", { fingerprint }),
  setMode: (mode: DeviceMode) =>
    invoke<HostDevices>("host_devices_set_mode", { mode }),
};

/** The 6 digits the device shows (the Host never displays them). */
export const validApprovalCode = (code: string) => /^\d{6}$/.test(code);

const messages = (): Record<string, string> => ({
  NOTHING_WAITING: t(
    "No device is waiting for that code. Check the code on the device.",
  ),
  LOCKED: t("Too many wrong codes. Wait a moment and try again."),
  INVALID: t("That input is not valid."),
  UNAVAILABLE: t("The local host did not answer."),
});

export const deviceErrorText = (cause: unknown): string =>
  messages()[typeof cause === "string" ? cause : ""] ??
  t("The local host did not answer.");
