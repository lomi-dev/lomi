# CLI compatibility

One catalog decides what Lomi does with each agent CLI:
[`catalog.rs`](https://github.com/lomi-dev/lomi-remote/blob/main/crates/lomi-cli-usage/src/catalog.rs)
in `lomi-remote/crates/lomi-cli-usage`. The desktop app and the Remote Host read
it; no feature keeps a list of its own. Names and icons for the interface live in
`src/cli-agents.ts` and are copied to Remote Web and Mobile with `pnpm cli:sync`.

Every CLI below is recognized in a terminal and can be started from the new-tab
menu. The table is generated from the catalog and a test fails when it is stale.

<!-- catalog -->

| CLI                | Command     | State        | Lomi MCP  | Chat                  | Titles | Quota | Updates |
| ------------------ | ----------- | ------------ | --------- | --------------------- | ------ | ----- | ------- |
| Aider              | `aider`     | –            | –         | –                     | –      | –     | PyPI    |
| Antigravity CLI    | `agy`       | OSC 7501     | one click | read-only, edit, full | yes    | yes   | vendor  |
| Claude Code        | `claude`    | OSC 7501     | one click | read-only, edit, full | yes    | yes   | npm     |
| Cline              | `cline`     | –            | one click | read-only, edit, full | –      | –     | npm     |
| Codebuff           | `codebuff`  | –            | –         | –                     | –      | –     | npm     |
| CodeWhale          | `codewhale` | working only | one click | read-only, edit, full | –      | –     | npm     |
| Codex              | `codex`     | OSC 7501     | one click | read-only, edit, full | yes    | yes   | npm     |
| Continue           | `cn`        | –            | –         | –                     | –      | –     | npm     |
| Crush              | `crush`     | OSC 7501     | one click | read-only, edit, full | –      | –     | npm     |
| DeepSeek Harness   | `dsh`       | –            | –         | full                  | –      | –     | npm     |
| Gemini CLI         | `gemini`    | title        | one click | read-only, edit, full | yes    | –     | npm     |
| GitHub Copilot CLI | `copilot`   | OSC 7501     | one click | read-only, edit, full | –      | –     | npm     |
| Goose              | `goose`     | OSC 7501     | one click | edit, full            | –      | –     | GitHub  |
| Grok Build         | `grok`      | OSC 7501     | one click | read-only, edit, full | –      | –     | vendor  |
| Hermes Agent       | `hermes`    | OSC 7501     | one click | read-only, edit, full | –      | –     | GitHub  |
| Kilo Code CLI      | `kilo`      | –            | one click | read-only, edit, full | –      | –     | npm     |
| Kimi Code CLI      | `kimi`      | –            | one click | read-only, edit, full | –      | yes   | npm     |
| Kiro CLI           | `kiro-cli`  | –            | one click | full                  | –      | –     | vendor  |
| Mistral Vibe       | `vibe`      | OSC 7501     | one click | read-only, edit, full | –      | –     | PyPI    |
| OpenClaw           | `openclaw`  | –            | one click | –                     | –      | –     | npm     |
| OpenCode           | `opencode`  | OSC 7501     | one click | read-only, edit, full | –      | –     | npm     |
| OpenHands          | `openhands` | –            | one click | read-only, edit, full | –      | –     | PyPI    |
| Pi Coding Agent    | `pi`        | OSC 7501     | one click | read-only, edit, full | –      | –     | npm     |
| Qwen Code          | `qwen`      | OSC 7501     | one click | read-only, edit, full | yes    | –     | npm     |
| Reasonix           | `reasonix`  | OSC 7501     | one click | read-only, edit, full | –      | –     | npm     |

<!-- /catalog -->

- **State**: how the icon knows that the CLI works, waits for you or has finished,
  and what sends the notification. `OSC 7501` and `title` need no setup in current
  versions. Claude Code and Codex can also be set up for older versions.
- **Lomi MCP**: `one click` writes Lomi's server to the CLI's own settings after
  you ask for it. The others explain in Settings why that is not possible.
- **Chat**: the access levels a chat thread may use. A level is missing when the
  CLI offers no way to hold it to that level. A mode in the CLI's own settings that
  approves everything does not apply below full access, but rules that allow single
  tools do. Grok Build also takes such rules from Claude Code's settings, where
  `bypassPermissions` allows every tool; only a read-only thread overrides that.
- **Titles**: Lomi can turn on the conversation title in the terminal title. The
  others set it on their own (for example OpenCode) or have no such setting.
- **Quota**: the remaining account quota is shown next to the account menu.
- **Updates**: where Lomi looks for the latest version. Homebrew installs always
  use Homebrew's own data.

## Add a CLI

1. Add the id to `CliId` in `lomi-remote/crates/lomi-remote-protocol/src/usage.rs`
   and `TitleCli`, and one entry to `CATALOG`. Check each fact against the CLI
   itself: a value nobody verified is `None`, `Manual` or `Unlimited`.
2. Add the name to `src/cli-agents.ts` and the mark to `src/cli-icons/`, then run
   `pnpm cli:sync`.
3. If it has an MCP settings file, add the path to `configuration_path` in
   `src-tauri/src/cli_mcp.rs`.
4. Run `UPDATE_DOCS=1 cargo test --lib cli_` in `src-tauri` and the contract
   generator in `lomi-remote` (the wire id changes the contract hash).
