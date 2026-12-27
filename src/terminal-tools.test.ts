import assert from "node:assert/strict";
import test from "node:test";
import { terminalTool } from "./terminal-tools.ts";

test("a detected agent wins over its process name", () => {
  assert.deepEqual(terminalTool("claude", "node"), {
    name: "Claude Code",
    cli: "claude",
  });
});

test("program names resolve to their tool", () => {
  for (const [program, name] of [
    ["vim.basic", "Vim"],
    ["nvim", "Neovim"],
    ["Python", "Python"],
    ["python3.12", "Python"],
    ["/opt/homebrew/bin/htop", "htop"],
    ["npm run dev", "npm"],
    ["my-Tool2", "my-Tool2"],
  ])
    assert.equal(terminalTool(undefined, program)?.name, name);
});

test("a shell or no program is not a tool", () => {
  for (const program of ["zsh", "-bash", "pwsh.exe", "", " ", null, undefined])
    assert.equal(terminalTool(undefined, program), undefined);
});
