import assert from "node:assert/strict";
import { test } from "node:test";
import {
  osc7Directory,
  osc7DirectoryCheck,
  oscLinkAllowed,
  sanitizePaste,
} from "./terminal-utils.ts";

test("paste cannot leave bracketed paste or carry control characters", () => {
  const out = sanitizePaste("a\x1b[201~\nrm -rf x\t\x03\x7f\u0085b");
  assert.equal(out, "a[201~\nrm -rf x\tb");
});

test("OSC 7 reads WSL reports as Linux paths", () => {
  assert.equal(
    osc7Directory("file://localhost/home/me/proj%20a/src", false),
    "/home/me/proj a/src",
  );
  assert.equal(osc7Directory("file://obcy-host/home/me", false), null);
});

test("OSC 7 checks WSL Linux paths without the Windows host", async () => {
  const checked: string[] = [];
  const missingOnHost = async (path: string) => {
    checked.push(path);
    throw new Error("Cannot open directory");
  };
  await osc7DirectoryCheck("/home/me/proj/src", true, missingOnHost);
  await assert.rejects(osc7DirectoryCheck("proj/src", true, missingOnHost));
  assert.deepEqual(checked, []);
  await assert.rejects(
    osc7DirectoryCheck("/home/me/proj/src", false, missingOnHost),
  );
  assert.deepEqual(checked, ["/home/me/proj/src"]);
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
