import { useEffect, useRef, useState } from "react";

const LENGTH = 6;
const digits = (text: string) => text.replace(/\D/g, "");

/**
 * A 6-digit code: one real input holds the whole value (typing, Backspace, paste and OS
 * autofill work natively), drawn as six cells with the caret in the next empty one.
 */
export function CodeInput({
  value,
  onChange,
  onComplete,
  disabled = false,
  invalid = false,
  autoFocus = false,
  label,
}: {
  value: string;
  onChange: (code: string) => void;
  onComplete?: (code: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  autoFocus?: boolean;
  label: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  // Runs after a parent Modal's showModal, which would otherwise focus its close button.
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);
  // The caret always stays at the end: the code is edited like a PIN, never in the middle.
  const toEnd = () => {
    const field = input.current;
    if (field) field.setSelectionRange(field.value.length, field.value.length);
  };
  const set = (text: string) => {
    const code = digits(text).slice(0, LENGTH);
    if (code === value) return;
    onChange(code);
    if (code.length === LENGTH) onComplete?.(code);
  };
  const active = Math.min(value.length, LENGTH - 1);
  return (
    <div
      className="code-input"
      data-invalid={invalid || undefined}
      data-disabled={disabled || undefined}
    >
      <input
        ref={input}
        className="code-input-field"
        inputMode="numeric"
        autoComplete="one-time-code"
        spellCheck={false}
        aria-label={label}
        // Read-only, not disabled, while busy: a disabled input would lose focus.
        readOnly={disabled}
        value={value}
        onFocus={() => {
          setFocused(true);
          toEnd();
        }}
        onBlur={() => setFocused(false)}
        onSelect={toEnd}
        onChange={(event) => set(event.currentTarget.value)}
        onPaste={(event) => {
          if (disabled) return;
          event.preventDefault();
          const pasted = digits(event.clipboardData.getData("text"));
          // A whole pasted code replaces what was typed; a fragment continues it.
          set(pasted.length >= LENGTH ? pasted : value + pasted);
        }}
      />
      {Array.from({ length: LENGTH }, (_, index) => (
        <span
          key={index}
          className="code-input-cell"
          aria-hidden="true"
          data-active={(focused && !disabled && index === active) || undefined}
          data-filled={index < value.length || undefined}
        >
          {value[index]}
        </span>
      ))}
    </div>
  );
}

/** A code to read out, in the same cells as `CodeInput`. */
export function CodeDisplay({ code, label }: { code: string; label: string }) {
  return (
    <div className="code-input" role="group" aria-label={label}>
      {Array.from(code.slice(0, LENGTH)).map((digit, index) => (
        <span key={index} className="code-input-cell" aria-hidden="true">
          {digit}
        </span>
      ))}
      <span className="code-input-reader">{code.split("").join(" ")}</span>
    </div>
  );
}
