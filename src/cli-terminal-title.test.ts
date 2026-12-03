import assert from "node:assert/strict";
import { test } from "node:test";
import { cliTerminalDisplayTitle } from "./cli-terminal-title.ts";

test("a Windows console's default title is not shown", () => {
  const exe = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  assert.equal(cliTerminalDisplayTitle(exe, null), null);
  assert.equal(cliTerminalDisplayTitle(`Administrator: ${exe}`, null), null);
  assert.equal(cliTerminalDisplayTitle(exe, "pwsh"), "pwsh");
  assert.equal(cliTerminalDisplayTitle("npm run dev", null), "npm run dev");
  assert.equal(
    cliTerminalDisplayTitle("C:\\Users\\me\\project", null),
    "C:\\Users\\me\\project",
  );
});
