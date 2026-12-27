import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { errorMessage } from "./api";
import { gitErrorHint } from "./git-model";
import { useT } from "./i18n";
import { Modal } from "./ui";

export interface GitPromptValues {
  fields: string[];
  checked: boolean;
  choice: string;
}
/** One question asked before a Git action: a form, a confirmation or both. */
export interface GitPrompt {
  title: string;
  text?: ReactNode;
  tone?: "warning" | "danger";
  fields?: {
    label: string;
    value?: string;
    placeholder?: string;
    optional?: boolean;
    /** Spaces become dashes while typing, since Git names cannot hold them. */
    name?: boolean;
  }[];
  choices?: { value: string; label: string; description: string }[];
  check?: { label: string; value: boolean };
  submit: string;
  run: (values: GitPromptValues) => Promise<unknown>;
}

export default function GitDialog({
  prompt,
  onClose,
}: {
  prompt: GitPrompt;
  onClose: () => void;
}) {
  const { t } = useT();
  const id = useId();
  const first = useRef<HTMLInputElement>(null);
  const [fields, setFields] = useState(
    () => prompt.fields?.map((field) => field.value ?? "") ?? [],
  );
  const [checked, setChecked] = useState(prompt.check?.value ?? false);
  const [choice, setChoice] = useState(prompt.choices?.[0].value ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const incomplete = prompt.fields?.some(
    (field, index) => !field.optional && !fields[index].trim(),
  );
  // Submitting the values a form opened with would change nothing.
  const unchanged =
    !!prompt.fields?.some((field) => field.value) &&
    prompt.fields.every(
      (field, index) => (field.value ?? "") === fields[index],
    );
  return (
    <Modal
      title={prompt.title}
      tone={prompt.tone}
      protectTheme={!!prompt.tone}
      closeDisabled={busy}
      initialFocus={first}
      onClose={onClose}
    >
      <form
        className="dialog-form dialog-layout git-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || incomplete || unchanged) return;
          setBusy(true);
          setError("");
          prompt
            .run({
              fields: fields.map((value) => value.trim()),
              checked,
              choice,
            })
            .then(onClose, (error) => {
              setError(errorMessage(error));
              setBusy(false);
            });
        }}
      >
        <div className="dialog-content">
          {prompt.text && <p>{prompt.text}</p>}
          {prompt.fields?.map((field, index) => (
            <label key={field.label}>
              {field.label}
              <input
                ref={index === 0 ? first : undefined}
                value={fields[index]}
                placeholder={field.placeholder}
                disabled={busy}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                onChange={(event) => {
                  const { value } = event.target;
                  setFields((current) =>
                    current.map((old, i) =>
                      i !== index
                        ? old
                        : field.name
                          ? value.replace(/\s+/g, "-")
                          : value,
                    ),
                  );
                }}
              />
            </label>
          ))}
          {prompt.choices && (
            <div
              className="git-choices"
              role="radiogroup"
              aria-label={prompt.title}
            >
              {prompt.choices.map((option) => (
                <label key={option.value} className="git-choice">
                  <input
                    type="radio"
                    name={id}
                    value={option.value}
                    checked={choice === option.value}
                    disabled={busy}
                    onChange={() => setChoice(option.value)}
                  />
                  <span>
                    <strong>{option.label}</strong>
                    {option.description}
                  </span>
                </label>
              ))}
            </div>
          )}
          {prompt.check && (
            <label className="git-check">
              <input
                type="checkbox"
                checked={checked}
                disabled={busy}
                onChange={(event) => setChecked(event.target.checked)}
              />
              {prompt.check.label}
            </label>
          )}
          {error && (
            <p className="text-error" role="alert" title={error}>
              {gitErrorHint(error) || error}
            </p>
          )}
        </div>
        <div className="dialog-actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={onClose}
          >
            {t("Cancel")}
          </button>
          <button
            type="submit"
            className={`button ${prompt.tone === "danger" ? "button-danger" : "button-primary"}`}
            disabled={busy || incomplete || unchanged}
          >
            {busy ? t("Working…") : prompt.submit}
          </button>
        </div>
      </form>
    </Modal>
  );
}
