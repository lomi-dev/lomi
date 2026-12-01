import { useCallback, useEffect, useState } from "react";
import {
  deviceErrorText,
  hostDevices,
  validApprovalCode,
  type DeviceMode,
  type HostDevices,
} from "./host-devices";
import { SettingRow, SettingsSection } from "./settings-ui";

const POLL_MS = 3000;

/**
 * Approval window of the local Host (plan-1.0 P3c.4): devices that may open tunnels,
 * the ones waiting, the code the owner types (it is shown on the device, never here),
 * and the auto/confirm mode.
 */
export function DeviceApprovals() {
  const [devices, setDevices] = useState<HostDevices | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = useCallback(async (action: () => Promise<HostDevices>) => {
    setBusy(true);
    try {
      setDevices(await action());
      setError("");
      return true;
    } catch (cause) {
      setError(deviceErrorText(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    let current = true;
    const refresh = () =>
      hostDevices
        .list()
        .then((d) => current && setDevices(d))
        .catch((cause) => current && setError(deviceErrorText(cause)));
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, []);

  const approve = async () => {
    if (await run(() => hostDevices.approve(code))) setCode("");
  };

  return (
    <SettingsSection
      title="Remote devices"
      description="Phones, browsers and other desktops that open terminals on this host. A device that asks for control shows a 6-digit code; type it here to allow it."
      count={devices?.grants.length}
    >
      {error && (
        <p className="settings-help" role="alert">
          {error}
        </p>
      )}
      <SettingRow label="Approve by code">
        <input
          className="text-input"
          inputMode="numeric"
          autoComplete="off"
          maxLength={6}
          placeholder="123456"
          aria-label="Code shown on the device"
          value={code}
          onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
          onKeyDown={(event) => {
            if (event.key === "Enter" && validApprovalCode(code) && !busy)
              void approve();
          }}
        />
        <button
          className="button"
          disabled={busy || !validApprovalCode(code)}
          onClick={() => void approve()}
        >
          Approve
        </button>
      </SettingRow>
      <SettingRow
        label="New devices"
        description="Automatic: read access at once, control waits for the code. Ask first: every new device waits for you."
      >
        <select
          value={devices?.mode ?? "confirm"}
          disabled={busy || !devices}
          onChange={(event) =>
            void run(() =>
              hostDevices.setMode(event.target.value as DeviceMode),
            )
          }
        >
          <option value="auto">Automatic</option>
          <option value="confirm">Ask first</option>
        </select>
      </SettingRow>
      {devices?.pending.map((p) => (
        <SettingRow
          key={p.circuit}
          label={p.deviceName}
          description={
            p.reason === "control"
              ? "Asks for control. Type the code it shows."
              : "New device waiting for approval."
          }
        >
          <button
            className="button"
            disabled={busy}
            onClick={() => void run(() => hostDevices.deny(p.circuit))}
          >
            Deny
          </button>
        </SettingRow>
      ))}
      {devices && !devices.grants.length && (
        <p className="settings-help">No devices yet.</p>
      )}
      {devices?.grants.map((g) => (
        <SettingRow
          key={g.fingerprint}
          label={g.name}
          description={`${g.kind}, ${g.level === "control" ? "control" : "read only"}${
            g.valid ? "" : ", not confirmed by the server"
          }`}
        >
          <button
            className="button"
            disabled={busy}
            onClick={() => void run(() => hostDevices.revoke(g.fingerprint))}
          >
            Revoke
          </button>
        </SettingRow>
      ))}
    </SettingsSection>
  );
}
