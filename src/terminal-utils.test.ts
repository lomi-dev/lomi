import assert from "node:assert/strict";
import { test } from "node:test";
import xterm from "@xterm/xterm";
import {
  osc7Directory,
  oscLinkAllowed,
  sanitizePaste,
  typedEnd,
} from "./terminal-utils.ts";

test("paste cannot leave bracketed paste or carry control characters", () => {
  const out = sanitizePaste("a\x1b[201~\nrm -rf x\t\x03\x7f\u0085b");
  assert.equal(out, "a[201~\nrm -rf x\tb");
});

test("OSC 7 accepts only file://localhost directories", () => {
  assert.equal(
    osc7Directory("file://localhost/Users/a%20b", false),
    "/Users/a b",
  );
  assert.equal(osc7Directory("file://obcy-host/etc", false), null);
  assert.equal(osc7Directory("file:///etc", false), null);
  assert.equal(osc7Directory("https://localhost/etc", false), null);
  assert.equal(osc7Directory("file://localhost/C:/x", true), "C:/x");
});

test("OSC 8 links need a modifier and http(s)", () => {
  const plain = { ctrlKey: false, metaKey: false };
  assert.equal(oscLinkAllowed(plain, "https://example.com"), false);
  assert.equal(
    oscLinkAllowed({ ...plain, metaKey: true }, "https://example.com"),
    true,
  );
  assert.equal(
    oscLinkAllowed({ ...plain, ctrlKey: true }, "file:///etc/passwd"),
    false,
  );
});

/** What a shell printed after its "$ " prompt, read back as Command blocks do. */
async function typed(output: string) {
  const terminal = new xterm.Terminal({ cols: 40, rows: 4 });
  await new Promise<void>((done) => terminal.write(`$ ${output}`, done));
  const line = terminal.buffer.active.getLine(0)!;
  return line.translateToString(true, 2, typedEnd(line, 2));
}

test("a right prompt is not part of the typed command", async () => {
  // zsh and fish jump over the gap before the right prompt.
  assert.equal(await typed("ls\x1b[K\x1b[20C[0] main"), "ls");
  // Typed blanks and wide characters stay.
  assert.equal(await typed('echo "a   b" 世界 ok'), 'echo "a   b" 世界 ok');
});
