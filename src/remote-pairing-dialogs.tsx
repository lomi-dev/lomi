import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { errorMessage } from "./api";
import { CodeDisplay, CodeInput } from "./CodeInput";
import { Check, Copy } from "./icons";
import { t, useT } from "./i18n";
import {
  CODE_LENGTH,
  connectStepOnStatus,
  errorCode,
  errorKey,
  extractCode,
  formatCode,
  formatCountdown,
  presetAccess,
  type ConnectStep,
} from "./remote-pairing-model";
import {
  onPairChanged,
  remotePairCodeCancel,
  remotePairCodeCreate,
  remotePairConfirm,
  remotePairRedeem,
  remotePairUnpair,
} from "./remote-pairing";
import { sharedHostSignIn } from "./shared-host";
import { Modal } from "./ui";

const errorText = (cause: unknown) => {
  const key = errorKey(cause);
  return key ? t(key) : errorMessage(cause);
};

function Done({
  step,
  me,
}: {
  step: ConnectStep & { step: "paired" };
  me: string;
}) {
  return (
    <div className="dialog-content" role="status">
      <p>
        <Check size={14} aria-hidden="true" />{" "}
        {t("Connected: {me} ↔ {partner}", {
          me,
          partner: step.partnerName,
        })}
      </p>
      <p>{t("Security code")}</p>
      <CodeDisplay
        code={step.check.replace("-", "")}
        label={t("Security code")}
        length={CODE_LENGTH}
      />
      <p className="settings-help">
        {t("Check that this code is the same on both devices.")}
      </p>
    </div>
  );
}

/** Creates a pairing code (Host side) and waits until the other device redeems it. */
export function ConnectDialog({
  name,
  accountId,
  onClose,
}: {
  name: string;
  accountId: string | undefined;
  onClose: () => void;
}) {
  useT();
  const [preset, setPreset] = useState<"view" | "work" | "full">("work");
  const [step, setStep] = useState<ConnectStep>({ step: "choose" });
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let alive = true;
    void onPairChanged((status) =>
      setStep((current) => connectStepOnStatus(current, status, Date.now())),
    ).then((unlisten) => (alive ? (stop = unlisten) : unlisten()));
    return () => {
      alive = false;
      stop?.();
    };
  }, []);

  const expiresAt = step.step === "code" ? step.created.code.expiresAt : null;
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= Number(expiresAt))
        setStep((s) => (s.step === "code" ? { step: "expired" } : s));
    }, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  const create = async () => {
    setStep({ step: "creating" });
    setNow(Date.now());
    try {
      setStep({
        step: "code",
        created: await remotePairCodeCreate(presetAccess(preset), name),
      });
    } catch (cause) {
      if (errorCode(cause) === "HOST_UNAVAILABLE" && accountId) {
        try {
          const presentation = await sharedHostSignIn(accountId);
          if (presentation) {
            const url = new URL(presentation.verificationUrl);
            url.searchParams.set("user_code", presentation.userCode);
            await openUrl(url.toString());
            setStep({ step: "signin", ...presentation });
            return;
          }
          // Already signed in: a Host started by this call serves pairing only after its
          // first heartbeat, so try a few more times before reporting it unavailable.
          for (let attempt = 0; attempt < 4; attempt++) {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            try {
              setStep({
                step: "code",
                created: await remotePairCodeCreate(presetAccess(preset), name),
              });
              return;
            } catch (retry) {
              if (errorCode(retry) !== "HOST_UNAVAILABLE") {
                setStep({ step: "error", message: errorText(retry) });
                return;
              }
            }
          }
        } catch (signIn) {
          setStep({ step: "error", message: errorText(signIn) });
          return;
        }
      }
      setStep({ step: "error", message: errorText(cause) });
    }
  };

  // "Codes match" grants the access on this computer; "Codes differ" disconnects.
  const decide = async (match: boolean) => {
    if (step.step !== "paired" || !step.pairId) return;
    try {
      if (match) {
        await remotePairConfirm(step.pairId);
        setStep({ ...step, pairId: undefined });
      } else {
        await remotePairUnpair();
        onClose();
      }
    } catch (cause) {
      setStep({ step: "error", message: errorText(cause) });
    }
  };

  const close = () => {
    if (step.step === "code") void remotePairCodeCancel().catch(() => {});
    onClose();
  };

  const presets = [
    ["view", t("View")],
    ["work", t("Work")],
    ["full", t("Full")],
  ] as const;
  return (
    <Modal
      title={t("Connect a device")}
      className="remote-sharing-dialog device-approval-dialog"
      onClose={close}
    >
      <div
        className="dialog-form dialog-layout"
        aria-busy={step.step === "creating"}
      >
        {step.step === "choose" && (
          <div className="dialog-content">
            <p>{t("What can the other device do on this computer?")}</p>
            <div className="pair-presets" role="group" aria-label={t("Access")}>
              {presets.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`button${preset === id ? " button-primary" : ""}`}
                  aria-pressed={preset === id}
                  onClick={() => setPreset(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="settings-help">
              {preset === "view"
                ? t("View: see terminals, chats, files and Git.")
                : preset === "work"
                  ? t("Work: also type, edit files and send chat messages.")
                  : t(
                      "Full: everything, including Git push and agent permissions.",
                    )}
            </p>
          </div>
        )}
        {step.step === "creating" && (
          <div className="dialog-content">
            <p role="status">{t("Creating the code…")}</p>
          </div>
        )}
        {step.step === "signin" && (
          <div className="dialog-content">
            <p>{t("Confirm this computer in the browser")}</p>
            <CodeDisplay
              code={step.userCode.replace(/[^A-Za-z0-9]/g, "")}
              label={t("Code to confirm in the browser")}
              length={Math.min(
                8,
                step.userCode.replace(/[^A-Za-z0-9]/g, "").length,
              )}
            />
            <p className="settings-help">
              {t("When you have confirmed it, continue.")}
            </p>
          </div>
        )}
        {step.step === "code" && (
          <div className="dialog-content">
            <p>
              {t("Enter this code on the other device, or scan the QR code.")}
            </p>
            <CodeDisplay
              code={step.created.code.code}
              label={t("Pairing code")}
              length={CODE_LENGTH}
            />
            <svg
              className="pair-qr"
              viewBox={`0 0 ${step.created.qr.size} ${step.created.qr.size}`}
              role="img"
              aria-label={t("QR code")}
              shapeRendering="crispEdges"
            >
              <rect
                x="0"
                y="0"
                width={step.created.qr.size}
                height={step.created.qr.size}
                fill="#fff"
              />
              <path d={step.created.qr.path} fill="#000" />
            </svg>
            <div className="pair-link">
              <code>{step.created.link}</code>
              <button
                type="button"
                className="icon-button"
                title={t("Copy link")}
                aria-label={t("Copy link")}
                onClick={() =>
                  void navigator.clipboard
                    .writeText(step.created.link)
                    .then(() => setCopied(true))
                    .catch(() => {})
                }
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </div>
            <p className="settings-help" role="timer">
              {t("Expires in {time}", {
                time: formatCountdown(step.created.code.expiresAt, now),
              })}
            </p>
          </div>
        )}
        {step.step === "expired" && (
          <div className="dialog-content">
            <p role="alert">{t("The code expired")}</p>
          </div>
        )}
        {step.step === "paired" && <Done step={step} me={name} />}
        {step.step === "dissolved" && (
          <div className="dialog-content">
            <p role="alert">{t("The connection was cancelled.")}</p>
          </div>
        )}
        {step.step === "error" && (
          <div className="dialog-content">
            <p role="alert">{step.message}</p>
          </div>
        )}
        <div className="dialog-actions">
          {step.step === "paired" && step.pairId ? (
            <>
              <button
                type="button"
                className="button"
                onClick={() => void decide(false)}
              >
                {t("Codes differ")}
              </button>
              <button
                type="button"
                className="button button-primary"
                onClick={() => void decide(true)}
              >
                {t("Codes match")}
              </button>
            </>
          ) : (
            <button type="button" className="button" onClick={close}>
              {step.step === "paired" || step.step === "dissolved"
                ? t("Close")
                : t("Cancel")}
            </button>
          )}
          {(step.step === "choose" || step.step === "error") && (
            <button
              type="button"
              className="button button-primary"
              onClick={() => void create()}
            >
              {t("Create code")}
            </button>
          )}
          {step.step === "signin" && (
            <button
              type="button"
              className="button button-primary"
              onClick={() => void create()}
            >
              {t("Continue")}
            </button>
          )}
          {step.step === "expired" && (
            <button
              type="button"
              className="button button-primary"
              onClick={() => void create()}
            >
              {t("New code")}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Redeems a code (or link) from another device. */
export function RedeemDialog({
  name,
  initialCode,
  onClose,
}: {
  name: string;
  initialCode: string;
  onClose: () => void;
}) {
  useT();
  const [code, setCode] = useState(extractCode(initialCode));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ check: string; partnerName: string }>();
  const redeem = async (value = code) => {
    if (busy || value.length !== CODE_LENGTH) return;
    setBusy(true);
    setError("");
    try {
      setDone(await remotePairRedeem(value, name));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t("I have a code")}
      className="remote-sharing-dialog device-approval-dialog"
      onClose={onClose}
    >
      <div className="dialog-form dialog-layout" aria-busy={busy}>
        {done ? (
          <Done
            step={{
              step: "paired",
              check: formatCode(done.check),
              partnerName: done.partnerName,
            }}
            me={name}
          />
        ) : (
          <div className="dialog-content">
            <p>{t("Enter the code shown on the other device.")}</p>
            <CodeInput
              label={t("Pairing code")}
              length={CODE_LENGTH}
              normalize={extractCode}
              value={code}
              disabled={busy}
              invalid={!!error}
              autoFocus
              onChange={(value) => {
                setCode(value);
                if (value) setError("");
              }}
              onComplete={(value) => void redeem(value)}
            />
            {error && <p role="alert">{error}</p>}
          </div>
        )}
        <div className="dialog-actions">
          <button type="button" className="button" onClick={onClose}>
            {done ? t("Close") : t("Cancel")}
          </button>
          {!done && (
            <button
              type="button"
              className="button button-primary"
              disabled={busy || code.length !== CODE_LENGTH}
              onClick={() => void redeem()}
            >
              {t("Connect")}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
