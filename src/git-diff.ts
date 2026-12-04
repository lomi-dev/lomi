import type { GitStatus } from "./api";

export interface DiffLine {
  kind: "header" | "hunk" | "context" | "addition" | "deletion";
  text: string;
  oldLine?: number;
  newLine?: number;
}

export function diffLines(patch: string): DiffLine[] {
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((text) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      return { kind: "hunk", text };
    }
    if (text.startsWith("diff --git ")) inHunk = false;
    if (inHunk) {
      if (text.startsWith("+"))
        return { kind: "addition", text, newLine: newLine++ };
      if (text.startsWith("-"))
        return { kind: "deletion", text, oldLine: oldLine++ };
      if (text.startsWith(" "))
        return {
          kind: "context",
          text,
          oldLine: oldLine++,
          newLine: newLine++,
        };
    }
    return { kind: "header", text };
  });
}

// The Git status letters of a file, or "" when Git lists no change for it.
// A diff tab is keyed on them so it reloads when Source Control (or a Git
// command elsewhere) stages, unstages, discards or commits the file.
export function diffStatusKey(
  repositories: GitStatus[],
  root: string,
  path: string,
) {
  const change = repositories
    .find((repository) => repository.root === root)
    ?.changes.find((change) => change.path === path);
  return change ? change.index + change.worktree : "";
}
