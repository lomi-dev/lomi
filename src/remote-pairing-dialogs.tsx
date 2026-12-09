import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { errorMessage } from "./api";
import { CodeDisplay, CodeInput } from "./CodeInput";
import { Check } from "./icons";
import { t, useT } from "./i18n";
import {
  CODE_LENGTH,
  canRedeem,
  connectStepOnCreated,
  connectStepOnTick,
  errorCode,
  errorKey,
  formatCountdown,
  presetAccess,
  redeemedStep,
  typedCode,
  type ConnectStep,
  type RedeemStep,
} from "./remote-pairing-model";
import {
  onPairChanged,
  onPairCreated,
  remotePairCodeCancel,
  remotePairCodeNew,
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

type Preset = "view" | "work" | "full";

/** "Connected: me ↔ partner" and the security code both devices must show. */
function Done({
  check,
  partnerName,
  me,
}: {
  check: string;
  partnerName: string;
  me: string;
}) {
  return (
    <>
      <p role="status">
        <Check size={14} aria-hidden="true" />{" "}
        {t("Connected: {me} ↔ {partner}", { me, partner: partnerName })}
      </p>
      <p>{t("Security code")}</p>
      <CodeDisplay
        code={check.replace("-", "")}
        label={t("Security code")}
        length={CODE_LENGTH}
      />
      <p className="settings-help">
        {t("Check that this code is the same on both devices.")}
      </p>
    </>
  );
}

/** Viewer: shows a code until the sharing computer redeems it, then the security code. */
export function ConnectDialog({
  name,
  onClose,
}: {
  name: string;
  onClose: () => void;
}) {
  useT();
  const [step, setStep] = useState<ConnectStep>({ step: "creating" });
  const [now, setNow] = useState(Date.now());

  const create = async () => {
    setStep({ step: "creating" });
    try {
      const shown = await remotePairCodeNew(name);
      // The relay's answer may already have moved the dialog on.
      setStep((s) => (s.step === "creating" ? { step: "code", ...shown } : s));
    } catch (cause) {
      setStep({ step: "error", message: errorText(cause) });
    }
  };

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void create();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let alive = true;
    void onPairCreated((created) =>
      setStep((current) => connectStepOnCreated(current, created)),
    ).then((unlisten) => (alive ? (stop = unlisten) : unlisten()));
    return () => {
      alive = false;
      stop?.();
    };
  }, []);

  const shown = step.step === "code";
  useEffect(() => {
    if (!shown) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      setStep((s) => connectStepOnTick(s, current));
    }, 1000);
    return () => clearInterval(timer);
  }, [shown]);

  const close = () => {
    if (step.step === "code" || step.step === "creating")
      void remotePairCodeCancel().catch(() => {});
    onClose();
  };

  // "Codes differ" disconnects; "Codes match" is only this device's acknowledgement.
  const differ = async () => {
    try {
      await remotePairUnpair();
      onClose();
    } catch (cause) {
      setStep({ step: "error", message: errorText(cause) });
    }
  };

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
        <div className="dialog-content">
          {step.step === "creating" && (
            <p role="status">{t("Creating the code…")}</p>
          )}
          {step.step === "code" && (
            <>
              <p>
                {t(
                  "Enter this code on the other computer, under I have a code.",
                )}
              </p>
              <CodeDisplay
                code={step.display.replace("-", "")}
                label={t("Pairing code")}
                length={CODE_LENGTH}
              />
              <p className="settings-help" role="timer">
                {t("Expires in {time}", {
                  time: formatCountdown(step.expiresAt, now),
                })}
              </p>
            </>
          )}
          {step.step === "expired" && (
            <p role="alert">{t("The code expired")}</p>
          )}
          {step.step === "mismatch" && (
            <p role="alert">{t("The code did not match; try again")}</p>
          )}
          {step.step === "paired" && (
            <>
              <Done
                check={step.check}
                partnerName={step.partnerName}
                me={name}
              />
              <p className="settings-help">
                {t("Waiting for confirmation on {name}", {
                  name: step.partnerName,
                })}
              </p>
            </>
          )}
          {step.step === "error" && <p role="alert">{step.message}</p>}
        </div>
        <div className="dialog-actions">
          {step.step === "paired" ? (
            <>
              <button
                type="button"
                className="button"
                onClick={() => void differ()}
              >
                {t("Codes differ")}
              </button>
              <button
                type="button"
                className="button button-primary"
                onClick={onClose}
              >
                {t("Codes match")}
              </button>
            </>
          ) : (
            <button type="button" className="button" onClick={close}>
              {t("Cancel")}
            </button>
          )}
          {(step.step === "expired" ||
            step.step === "mismatch" ||
            step.step === "error") && (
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

/** Sharer: types the viewer's code, chooses the access and connects. */
export function RedeemDialog({
  name,
  accountId,
  onClose,
}: {
  name: string;
  accountId: string | undefined;
  onClose: () => void;
}) {
  useT();
  const [code, setCode] = useState("");
  const [preset, setPreset] = useState<Preset>("work");
  const [step, setStep] = useState<RedeemStep>({ step: "form" });
  const [error, setError] = useState("");

  const redeem = () => remotePairRedeem(code, presetAccess(preset), name);
  const finish = (status: Awaited<ReturnType<typeof redeem>>) => {
    const paired = redeemedStep(status);
    if (paired) setStep(paired);
    else throw new Error("INVALID_ARGUMENT");
  };
  const connect = async () => {
    if (step.step === "busy" || !canRedeem(code)) return;
    setStep({ step: "busy" });
    setError("");
    try {
      finish(await redeem());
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
              finish(await redeem());
              return;
            } catch (retry) {
              if (errorCode(retry) !== "HOST_UNAVAILABLE") {
                setError(errorText(retry));
                setStep({ step: "form" });
                return;
              }
            }
          }
        } catch (signIn) {
          setError(errorText(signIn));
          setStep({ step: "form" });
          return;
        }
      }
      setError(errorText(cause));
      setStep({ step: "form" });
    }
  };

  // The other device answered "Codes differ" (or the pair ended): nothing was granted.
  const pendingPair = step.step === "paired" ? step.pairId : null;
  useEffect(() => {
    if (!pendingPair) return;
    const off = onPairChanged((status) => {
      if (status.pair?.pairId === pendingPair) return;
      setCode("");
      setStep({ step: "form" });
      setError(
        t("The other device reported different codes. Nothing was shared."),
      );
    });
    return () => void off.then((unlisten) => unlisten());
  }, [pendingPair]);

  // "Codes match" grants the chosen access on this computer; "Codes differ" disconnects.
  const decide = async (match: boolean) => {
    if (step.step !== "paired") return;
    try {
      if (match) await remotePairConfirm(step.pairId);
      else await remotePairUnpair();
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  const presets = [
    ["view", t("View")],
    ["work", t("Work")],
    ["full", t("Full")],
  ] as const;
  const busy = step.step === "busy";
  return (
    <Modal
      title={t("I have a code")}
      className="remote-sharing-dialog device-approval-dialog"
      onClose={onClose}
    >
      <div className="dialog-form dialog-layout" aria-busy={busy}>
        <div className="dialog-content">
          {(step.step === "form" || step.step === "busy") && (
            <>
              <p>{t("Enter the code shown on the other device.")}</p>
              <CodeInput
                label={t("Pairing code")}
                length={CODE_LENGTH}
                normalize={typedCode}
                value={code}
                disabled={busy}
                invalid={!!error}
                autoFocus
                onChange={(value) => {
                  setCode(value);
                  if (value) setError("");
                }}
              />
              <p>{t("What can the other device do on this computer?")}</p>
              <div
                className="pair-presets"
                role="group"
                aria-label={t("Access")}
              >
                {presets.map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`button${preset === id ? " button-primary" : ""}`}
                    aria-pressed={preset === id}
                    disabled={busy}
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
                    ? t(
                        "Work: also type in terminals, edit files and chat. A terminal can read and change everything your account can on this computer.",
                      )
                    : t(
                        "Full: everything, including Git push and agent permissions.",
                      )}
              </p>
            </>
          )}
          {step.step === "signin" && (
            <>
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
            </>
          )}
          {step.step === "paired" && (
            <Done check={step.check} partnerName={step.partnerName} me={name} />
          )}
          {error && <p role="alert">{error}</p>}
        </div>
        <div className="dialog-actions">
          {step.step === "paired" ? (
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
            <>
              <button type="button" className="button" onClick={onClose}>
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="button button-primary"
                disabled={busy || (step.step === "form" && !canRedeem(code))}
                onClick={() => void connect()}
              >
                {step.step === "signin" ? t("Continue") : t("Connect")}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
