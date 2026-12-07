import { useEffect, useRef, useState } from "react";

const digits = (text: string) => text.replace(/\D/g, "");

/**
 * A fixed-length code (6 digits by default): one real input holds the whole value (typing,
 * Backspace, paste and OS autofill work natively), drawn as cells with the caret in the next
 * empty one. `normalize` maps raw text to the value; a non-default one makes the input textual.
 */
export function CodeInput({
  value,
  onChange,
  onComplete,
  disabled = false,
  invalid = false,
  autoFocus = false,
  label,
  length = 6,
  normalize = digits,
}: {
  value: string;
  onChange: (code: string) => void;
  onComplete?: (code: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  autoFocus?: boolean;
  label: string;
  length?: number;
  normalize?: (text: string) => string;
}) {
  const numeric = normalize === digits;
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
    const code = normalize(text).slice(0, length);
    if (code === value) return;
    onChange(code);
    if (code.length === length) onComplete?.(code);
  };
  const active = Math.min(value.length, length - 1);
  return (
    <div
      className="code-input"
      data-invalid={invalid || undefined}
      data-disabled={disabled || undefined}
      data-length={length}
    >
      <input
        ref={input}
        className="code-input-field"
        inputMode={numeric ? "numeric" : "text"}
        autoCapitalize={numeric ? undefined : "characters"}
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
          const pasted = normalize(event.clipboardData.getData("text"));
          // A whole pasted code replaces what was typed; a fragment continues it.
          set(pasted.length >= length ? pasted : value + pasted);
        }}
      />
      {Array.from({ length }, (_, index) => (
        <span
          key={index}
          className="code-input-cell"
          aria-hidden="true"
          data-gap={isGap(index, length) || undefined}
          data-active={(focused && !disabled && index === active) || undefined}
          data-filled={index < value.length || undefined}
        >
          {value[index]}
        </span>
      ))}
    </div>
  );
}

/** A visual group separator: after 3 cells of 6, after 4 cells of 8. */
const isGap = (index: number, length: number) =>
  index === (length === 8 ? 3 : 2) && length > 4;

/** A code to read out, in the same cells as `CodeInput`. */
export function CodeDisplay({
  code,
  label,
  length = 6,
}: {
  code: string;
  label: string;
  length?: number;
}) {
  return (
    <div
      className="code-input"
      role="group"
      aria-label={label}
      data-length={length}
    >
      {Array.from(code.slice(0, length)).map((digit, index) => (
        <span
          key={index}
          className="code-input-cell"
          aria-hidden="true"
          data-gap={isGap(index, length) || undefined}
        >
          {digit}
        </span>
      ))}
      <span className="code-input-reader">{code.split("").join(" ")}</span>
    </div>
  );
}
