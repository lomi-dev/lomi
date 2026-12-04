import assert from "node:assert/strict";
import { test } from "node:test";
import {
  osc7Directory,
  oscLinkAllowed,
  sanitizePaste,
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

test("OSC 7 reads bash, zsh, fish, PowerShell and WSL reports as URLs", () => {
  // bash, zsh and fish escape `%`, `#`, `?` and space before they report.
  assert.equal(
    osc7Directory("file://localhost/tmp/a%23b%20c%3Fd%25e", false),
    "/tmp/a#b c?d%e",
  );
  // WSL shells report Linux paths, so they do not use Windows paths.
  assert.equal(
    osc7Directory("file://localhost/mnt/c/a%23b", false),
    "/mnt/c/a#b",
  );
  // Git Bash on Windows reports `/c/...`, which is not a drive path.
  assert.equal(
    osc7Directory("file://localhost/c/Users/a%23b", true),
    "/c/Users/a#b",
  );
  // Escaped drive paths with forward slashes keep the URL rules.
  assert.equal(
    osc7Directory("file://localhost/C:/a%23b%20c", true),
    "C:/a#b c",
  );
  // PowerShell's AbsoluteUri has no `localhost` and stays refused here.
  assert.equal(osc7Directory("file:///C:/a%23b", true), null);
});

test("OSC 7 keeps cmd folders with # or % in the name", () => {
  // cmd's PROMPT sends `file://localhost/$P` with the raw folder.
  const cmd = (folder: string) =>
    osc7Directory(`file://localhost/${folder}`, true);
  assert.equal(cmd("C:\\Projects\\C#\\app"), "C:/Projects/C#/app");
  assert.equal(cmd("C:\\work\\100%\\x"), "C:/work/100%/x");
  assert.equal(cmd("C:\\work\\a%20b"), "C:/work/a%20b");
  assert.equal(cmd("C:\\Users\\me\\My Docs"), "C:/Users/me/My Docs");
  assert.equal(cmd("C:\\"), "C:/");
  assert.equal(cmd("C:\\a\x07b"), null);
  assert.equal(cmd("C:\\a\nb"), null);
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
