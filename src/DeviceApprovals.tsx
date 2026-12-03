import { useCallback, useEffect, useState } from "react";
import { Globe, Laptop, Smartphone, X } from "lucide-react";
import { openDeviceApproval } from "./DevicePairing";
import Select from "./Select";
import {
  deviceErrorText,
  hostDevices,
  type DeviceGrant,
  type DeviceMode,
  type HostDevices,
} from "./host-devices";
import { currentLocale, t, useT } from "./i18n";
import { SettingRow, SettingsSection } from "./settings-ui";

const POLL_MS = 3000;

const KIND_ICONS: Record<string, typeof Laptop> = {
  desktop: Laptop,
  mobile: Smartphone,
  web: Globe,
};

/** Grants with the same name get a short key suffix, so two "Lomi Desktop" rows can be told apart. */
function deviceNames(grants: DeviceGrant[]) {
  const counts = new Map<string, number>();
  for (const g of grants) counts.set(g.name, (counts.get(g.name) ?? 0) + 1);
  return (g: DeviceGrant) =>
    (counts.get(g.name) ?? 0) > 1
      ? `${g.name} · ${g.fingerprint
          .replace(/[^0-9a-z]/gi, "")
          .slice(0, 4)
          .toUpperCase()}`
      : g.name;
}

/**
 * Devices of the local Host (plan-1.0 P3c.4): requests waiting for the owner, the policy for
 * new devices, and the devices that may connect. The Host answers only while something is
 * shared; the code is shown on the device and typed here, never shown by the Host.
 */
export function DeviceApprovals({ running }: { running: boolean }) {
  useT();
  const [devices, setDevices] = useState<HostDevices | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = useCallback(async (action: () => Promise<HostDevices>) => {
    setBusy(true);
    try {
      setDevices(await action());
      setError("");
    } catch (cause) {
      setError(deviceErrorText(cause));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!running) {
      setDevices(null);
      return;
    }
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
  }, [running]);

  const name = deviceNames(devices?.grants ?? []);
  const date = new Intl.DateTimeFormat(currentLocale(), {
    dateStyle: "medium",
  });

  return (
    <>
      {!!devices?.pending.length && (
        <SettingsSection title={t("Waiting")} count={devices.pending.length}>
          {devices.pending.map((p) => (
            <SettingRow
              key={p.circuit}
              label={p.deviceName}
              description={
                p.reason === "control"
                  ? t("Asks for control")
                  : t("Wants to connect")
              }
            >
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void run(() => hostDevices.deny(p.circuit))}
              >
                {t("Deny")}
              </button>
              <button
                type="button"
                className="button button-primary"
                disabled={busy}
                onClick={() =>
                  openDeviceApproval({
                    deviceName: p.deviceName,
                    reason: p.reason,
                  })
                }
              >
                {t("Approve")}
              </button>
            </SettingRow>
          ))}
        </SettingsSection>
      )}

      <SettingsSection
        title={t("Devices")}
        count={devices?.grants.length || undefined}
        actions={
          running && (
            <button
              type="button"
              className="button"
              onClick={() => openDeviceApproval()}
            >
              {t("Enter code")}
            </button>
          )
        }
      >
        {!running ? (
          <p className="settings-help">
            {t("Share a workspace to manage devices.")}
          </p>
        ) : (
          <>
            {error && (
              <p className="settings-help" role="alert" data-tone="error">
                {error}
              </p>
            )}
            <SettingRow label={t("New devices")}>
              <Select
                value={devices?.mode ?? "confirm"}
                disabled={busy || !devices}
                aria-label={t("New devices")}
                options={[
                  { value: "confirm", label: t("Ask me first") },
                  { value: "auto", label: t("View at once") },
                ]}
                onChange={(mode) =>
                  void run(() => hostDevices.setMode(mode as DeviceMode))
                }
              />
            </SettingRow>
            {devices?.grants.map((g) => {
              const Icon = KIND_ICONS[g.kind] ?? Laptop;
              const added = Number(g.grantedAt);
              return (
                <SettingRow
                  key={g.fingerprint}
                  className="device-row"
                  label={
                    <span className="device-name">
                      <Icon size={15} aria-hidden="true" />
                      {name(g)}
                    </span>
                  }
                  description={
                    g.valid
                      ? added
                        ? date.format(added)
                        : undefined
                      : t("Not confirmed by the server")
                  }
                >
                  <span className="device-level">
                    {g.level === "control" ? t("Control") : t("View")}
                  </span>
                  <button
                    type="button"
                    className="icon-button device-remove"
                    title={t("Remove {name}", { name: name(g) })}
                    aria-label={t("Remove {name}", { name: name(g) })}
                    disabled={busy}
                    onClick={() =>
                      void run(() => hostDevices.revoke(g.fingerprint))
                    }
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </SettingRow>
              );
            })}
          </>
        )}
      </SettingsSection>
    </>
  );
}
