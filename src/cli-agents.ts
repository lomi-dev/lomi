/**
 * Ids and names of every CLI Lomi supports. The Rust catalog
 * (`lomi-remote/crates/lomi-cli-usage/src/catalog.rs`) owns what each CLI can do;
 * a test in `src-tauri/src/cli_catalog.rs` fails when the two lists differ.
 */
export const cliNames = {
  codex: "Codex",
  agy: "Antigravity CLI",
  claude: "Claude Code",
  gemini: "Gemini CLI",
  copilot: "GitHub Copilot CLI",
  opencode: "OpenCode",
  openclaw: "OpenClaw",
  hermes: "Hermes Agent",
  pi: "Pi Coding Agent",
  kilo: "Kilo Code CLI",
  qwen: "Qwen Code",
  kiro: "Kiro CLI",
  vibe: "Mistral Vibe",
  kimi: "Kimi Code CLI",
  grok: "Grok Build",
  dsh: "DeepSeek Harness",
  openhands: "OpenHands",
  cline: "Cline",
  goose: "Goose",
  aider: "Aider",
  codewhale: "CodeWhale",
  continue: "Continue",
  reasonix: "Reasonix",
  crush: "Crush",
  codebuff: "Codebuff",
} as const;

export type CliAgent = keyof typeof cliNames;

/** `app` names of OSC 7501 program status reports that differ from the CLI's id. */
export const cliStatusNames: Readonly<Record<string, CliAgent>> = {
  "claude-code": "claude",
  antigravity: "agy",
  "qwen-code": "qwen",
};

/** Marks drawn in the text colour. `cli-icons/<id>.svg` holds every mark; Aider, Crush and Codebuff publish none. */
export const monochromeClis: readonly CliAgent[] = [
  "cline",
  "codewhale",
  "codex",
  "copilot",
  "goose",
  "grok",
  "hermes",
  "kilo",
  "kimi",
  "kiro",
  "opencode",
];
