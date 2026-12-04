import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = /const SCRIPT: &str = r#"(.*?)"#;/s.exec(
  readFileSync(new URL("../src-tauri/src/browser.rs", import.meta.url), "utf8"),
)![1];

// Runs the page script with a stub window and returns what one key press does.
function press(macOS: boolean, keys: string) {
  const parts = keys.split("+");
  const signals: string[] = [];
  let keydown = (_event: object) => {};
  let prevented = false;
  runInNewContext(source.replaceAll("__MACOS__", String(macOS)), {
    addEventListener: (type: string, listener: typeof keydown) => {
      if (type === "keydown") keydown = listener;
    },
    history: {},
    window: {
      __TAURI_INTERNALS__: {
        invoke: async (_command: string, { signal }: { signal: string }) =>
          signals.push(signal),
      },
    },
  });
  keydown({
    isTrusted: true,
    isComposing: false,
    key: parts.at(-1),
    ctrlKey: parts.includes("Ctrl"),
    metaKey: parts.includes("Meta"),
    altKey: parts.includes("Alt"),
    shiftKey: parts.includes("Shift"),
    preventDefault: () => (prevented = true),
  });
  assert.equal(prevented, signals.length > 0, keys);
  return signals[0];
}

const actions = { l: "address", w: "close", f: "find" };

test("browser page shortcuts use Cmd on macOS and leave Ctrl to the page", () => {
  for (const [key, signal] of Object.entries(actions)) {
    assert.equal(press(true, `Meta+${key}`), signal);
    assert.equal(press(true, `Meta+${key.toUpperCase()}`), signal);
    for (const modifiers of ["Ctrl", "Ctrl+Meta", "Meta+Shift", "Meta+Alt"])
      assert.equal(press(true, `${modifiers}+${key}`), undefined, modifiers);
  }
});

test("browser page shortcuts keep Ctrl on Windows and Linux", () => {
  for (const [key, signal] of Object.entries(actions)) {
    for (const modifiers of ["Ctrl", "Meta", "Ctrl+Meta"])
      assert.equal(press(false, `${modifiers}+${key}`), signal, modifiers);
    for (const modifiers of ["Ctrl+Shift", "Ctrl+Alt"])
      assert.equal(press(false, `${modifiers}+${key}`), undefined, modifiers);
  }
});
