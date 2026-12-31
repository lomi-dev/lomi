# Lomi agent instructions

## Project

Lomi is a desktop ADE application developed incrementally around project
folders, named workspaces, and terminal tabs. A project owns workspaces sharing
its folder; each workspace owns tabs; each terminal tab owns a default shell
environment and a tree of terminal, file editor, browser, and Android panels. Browser, Android,
file, diff, and commit tabs do not own shells. There is no hardcoded tab count limit.

The current milestone includes project selection, workspaces, tabs, a file
explorer, CodeMirror file editing, conditional Git Source Control, native terminals with splits and
background streaming, session restoration, and configurable shortcuts in the
Settings tab's Keybinds page. Add further product functionality only
when requested. Do not infer a detailed ADE feature set from the project name
or acronym.

## Technology and structure

- Tauri 2 hosts the desktop application and its native window.
- Rust implements the native application in `src-tauri/src/`.
- React and TypeScript implement the interface in `src/`.
- Vite serves the frontend during development and builds it into `dist/`.
- The default desktop owns local terminals, file operations, Git, and coding
  tools without an installed Lomi Remote Host. `desktop_runtime.rs` exposes the
  immutable `workspaceBackend` capability through `app_info`. There is one
  desktop build: local workspaces are always local, and the Remote client is
  always compiled in. `remoteClient` (`app_info`, `desktop_runtime_info`) is
  true when the five `LOMI_HOST_*` pins were set at build time; `remote_core_*`
  and `remote_client_*` are rejected otherwise. The opt-in
  `remote-host` Cargo feature (used by no build) retains the shared Host
  workspace backend.
- Share remotely (signed in, Remote pins) runs the same Host as the CLI inside
  this process (`embedded_host.rs`, `lomi_host::start_embedded`) over the
  app's own `lomi-terminal` service and chat engine, with its profile in
  `app_data/host`; `shared_host_*` commands reach it over the same local IPC.
  It starts on the first share and stops after the last unshare; terminals
  and chats stay. Sharing adopts the workspace's running terminals; terminals
  other devices open become tabs attached to the existing session
  (`start_terminal` `attach`). Sign-in needs no setup step: the first share
  configures the storage the CLI picks and opens the device page with its
  code; the Host is bound to the desktop account that approved it
  (`host-account.json`), and another account gets a new Host (the old profile is removed). Sharing
  sets the workspace's Host chat level to Send. The app's own Host is left out
  of the Remote list, and idle sleep is prevented while it runs. Closing the
  app stops sharing; `shared-workspaces.json` lets the next launch offer to
  resume it, and the Host unshares anything not on that list. Signing out
  stops all sharing; signed out, sharing and Settings → Remote are off.
  Deleting a shared workspace unshares it first.
  Never switch backends after an operation has started or replay an uncertain
  Host effect locally. Preserve pending Host journals and writer participants
  for explicit recovery in a Host-enabled build.
- The shared Remote core (`lomi-remote-core`, plan-1.0 P2.19) runs natively in
  `src-tauri/src/remote_core/` (always compiled; active when the build pins the
  five Remote values and `LOMI_REMOTE_CONTRACT_HASH`). A sans-I/O `engine` owns the link and the Host directory; the
  actor performs `POST /remote/session` with the desktop bearer (never in the
  webview), the relay link (`/relay` on the pinned relay origin) and keeps the
  sealed directory in `app_data/remote-core/directory.bin` with its key in the
  OS keychain. Sign-out, revoke, another local user or Remote account destroy
  key and blob. The list is fresh only while the link is ready and heard from
  within 8 s; 16 s without confirmation sets `degraded`. Token renewal uses the
  core's lead and minimum interval. The webview reads state through
  `remote_core_*` commands (`src/remote-core-instance.ts`); the session
  exchange answers 401 until `remote_core_authorize` has authorized the
  desktop session. `src/RemoteAccessSettings.tsx` (Settings → Remote) connects
  the core and authorizes this device; shared workspaces open as panels in the
  main window.
- The same actor owns the device tunnels (plan-1.0 P3c, `remote_client.rs`).
  The core's link, directory and tunnels are bridge handles (`remote_core/bridge.rs`,
  the boundary web and mobile use). This install's device identity (97-byte seed,
  public bundle) is made by the core and kept in one OS keychain item
  (`device-identity`), registered with `POST /remote/devices` and wiped with the
  directory. Tunnel records reach the webview as raw bytes over a Tauri channel
  (`kind u8 | stream u32 BE | bytes`: 1 message, 2 event, 3 terminal message
  the core decoded; `remote_client_open/op/send`, where a `message` header on
  send makes the core encode a terminal client message); opening a
  tunnel refuses an unpinned or changed Host key until the owner accepts it.
  `src/remote-client.ts` exposes the port shape Remote Web's `HostTunnel` takes.
  `host_devices.rs` is the Settings, Remote device approval window over the local
  Host IPC (`devices.*`); the Host never shows the approval code, the owner types
  the one the device shows. `src/DevicePairing.tsx` shows a waiting device
  as a toast whose Approve opens the code dialog; on the device, the stage
  of a workspace waiting for approval is dimmed behind an Authenticate card
  whose dialog shows the code. Debug builds can log a tunnel run with
  `LOMI_TUNNEL_PROBE_FILE`.
- Settings → Remote pairs two devices with a typed code only (no QR code, link
  or deep link). "Connect a device" (viewer) shows a code the core made
  (`remote_pair_code_new`, `directory.pairCodeNew`); the actor applies the
  relay's `pair.created` with `directory.applyPairCreated`, emits
  `remote-pair-created` and hands the keys to the own Host with `pair.trust`.
  "I have a code" (sharer) redeems it on the embedded Host with a
  View/Work/Full preset (`remote_pair_redeem` → `pair.redeem`). Both sides
  run CPace on the code; the server only relays opaque values. A wrong code
  fails locally and the viewer starts a new exchange (3 per code); the viewer
  confirms with `POST /remote/pair/confirm` and the pair is ready.
- Plain CSS defines the interface and theme in `src/styles.css`.
- `src/model.ts` owns the persisted layout and pure layout transformations.
  Workspace tabs are terminals with pane layouts, file editors with project-relative
  paths and positions, read-only file diffs with a repository path and staged/working
  comparison, browsers with an HTTP(S) URL, Android phones with a device UUID, or commit views with a repository
  path and full commit hash.
  Any tab except a diff or commit accepts dropped tabs; a standalone panel then
  moves into a new layout container with its own ID. Dragging tabs into a layout preserves pane IDs,
  editor buffers, and running PTYs; moved terminal panes may override the tab's default shell profile, including after restoration.
  Ctrl/Alt-dragging a pane heading onto another workspace tab moves that pane;
  tab edges, gaps, and the new-tab button extract it into a separate tab. Publish
  both ownership changes atomically without closing any moved runtime.
  Keep terminal operations scoped to
  terminal tabs and preserve compatibility with saved tabs without a type.
- `src/useSettingsTab.ts` owns the single application-level Settings state,
  available with or without a project. `src/SettingsDialog.tsx` shows it as a
  modal sheet over the workbench (not a tab); the sheet stays mounted while
  closed. It does not enter the persisted workspace model or allocate a shell.
  `src/SettingsPanel.tsx` uses the main view's shared preference providers;
  inactive views retain their drafts and runtimes. Escape, the close button, the
  backdrop and the close shortcut return to the workspace or Welcome. Native settings requests target
  main with revisioned events and a subscribe-before-ready backlog handoff.
- `src/Workbench.tsx` coordinates projects, workspaces, tabs, and persistence.
  Workspaces, Explorer, and Source Control have independently assigned sidebar sides; opposite
  sides can stay open together. `src/Sidebar.tsx` resizes them, and
  `src/SidebarToggle.tsx` exposes placement through the status-bar context menus.
  `src/Workspaces.tsx` lists workspaces across all project folders, with
  a flat list of all open panels beneath each workspace. Disclosures do not
  start runtimes; selecting a panel activates its owning workspace, tab and
  pane. Double-clicking also reveals that panel's border for one second,
  including standalone tabs and every mixed-layout panel type. Repeated
  double-clicks restart the reveal; navigation clears it. Reduced motion uses
  a static border. Retained Dockview hosts provide the shared reveal target;
  browser viewports reserve its frame outside the native child webview.
  CLI icons
  show blue working, orange attention and red error dots from retained terminal
  signals, with errors taking precedence over attention and work. A CLI that
  reports its structured OSC 7501 lifecycle states (or, for Gemini CLI, marks
  them in its title) is shown by them; account quota windows remain in the usage
  display and never override that turn state. The native terminal model answers
  the `OSC 7501;?` support query for local and Host terminals; xterm must not.
  A change of the reported state also makes the inbox entry (blocked or error:
  attention, done: finished), and that CLI's own OSC 9/777 notifications are then
  ignored. For other CLIs, fresh confirmed quota exhaustion is matched to the
  same terminal session, CLI and native PID. Usage-reader failures and stale
  quota values are not CLI errors. Freeform OSC 9
  notifications enter the inbox without changing activity; completion text is
  not evidence of a question. Known CLI labels fall back to their display names
  when a conversation title is missing or is only a UUID or version number.
  Do not infer agent activity from arbitrary terminal output. Remote
  workspace panes get the same icons, dots and inbox entries from the Host's
  directory (`agent` per terminal: CLI, busy title, raw OSC 7501/9;4/777
  bodies and counters), parsed by the same rules in `src/remote-terminal-agent.ts`
  and fed into `terminal-runtime.ts` (`observeRemoteTerminalAgents`); counter
  changes, never first sight, become inbox entries (`notify_agent` with
  `remote`, no cloud push), and Host `cli.usage` reports keyed `pane:<id>`
  mark quota exhaustion. Adding a
  workspace from this panel may reuse a folder with separate tabs and terminals.
  Workspace creation and context-menu rename/delete actions live only in this
  sidebar. Removing the last workspace removes its project from the session,
  preserving files on disk and checking unsaved editor buffers before closing.
  Preserve legacy left-sidebar settings when restoring older sessions.
  Workspace rows are always expanded. Their icon is the custom logo from
  Customize workspace (`app_data/workspace-logos/<sha>.<ext>`), else a chosen
  icon, else the project favicon (`workspace_logo.rs`, bounded search inside
  the project), else the GitHub owner avatar of `origin`, else a folder.
- `src/editor-service.ts` loads the editor on demand; `src/editor-runtime.ts`
  keeps shared CodeMirror buffers and history outside React. `src/FileEditor.tsx`
  mounts visible file panels. `src/editor-text.ts` preserves exact line endings.
  `src-tauri/src/files/editor.rs` implements scoped reads, atomic saves with
  revision checks, encoding preservation, and native file watches.
  Disk reloads (external changes, Reload) apply as one undoable change
  (`replaceEditorText`), so undo history survives them; large-file mode
  switches through compartments without replacing the state.
- Settings → Editor (`src/EditorSettingsPage.tsx`) stores display and save
  options in webview storage (`src/editor-view-settings.ts`): auto save (off,
  after 1 s, on focus change; never for conflicts, read-only or untitled
  files), minimap, indent guides, bracket pair colors, sticky scroll,
  breadcrumbs (path and enclosing symbols), rendered whitespace and language
  servers. `src/editor-visuals.ts` builds the display extensions; large files
  get only whitespace rendering.
- Language servers: `src-tauri/src/lsp.rs` starts only servers from a fixed
  catalog that are already installed (typescript-language-server,
  rust-analyzer, pyright/basedpyright/pylsp, gopls, clangd,
  vscode-langservers-extracted, yaml-language-server), one per server and
  project root, and pipes framed JSON-RPC to `src/editor-lsp.ts`
  (`@codemirror/lsp-client`). The setting is off by default because servers
  run project code (build scripts, plugins). Lomi never installs or configures a server; a
  missing one shows "No language server" in the editor status bar. Cross-file
  jumps open the file through `showEditorFile` in `src/editor-service.ts`.
- `src/editor-preferences.ts` validates indentation preferences;
  `src/EditorPreferencesProvider.tsx` synchronizes them across windows.
  Persisted editor preferences in `editor-preferences.json` are handled through
  `src-tauri/src/editor_preferences.rs`. Apply changes to shared buffers through
  CodeMirror compartments without replacing text, selections, or undo history.
  The editor status bar changes indentation and language for the current shared
  buffer only. Keep these overrides across tab/workspace switches and let users
  restore the defaults; language selection must not rename the file. Load parsers
  on demand and ignore stale results after language switches or buffer disposal.
- `src/plugins/` owns trusted local plugin metadata, lifecycle, view/command/fill
  registries, placeholders and Settings management. `@lomi-dev/plugin-sdk` from the separate
  `lomi-dev/plugin-sdk` repository is the external author contract. The host
  imports its installed pure exports; do not reintroduce SDK source copies.
  Main
  imports executable ESM through the plugin protocol; the Settings tab manages
  metadata and approves immutable revision trust in the same trusted view.
  `src-tauri/src/plugins.rs` serializes bounded installs/removals and checks
  caller, path containment, content identity and close approvals. Themes supplied
  by packages are data-only, available without code, immutable, and duplicable.
  Disable/uninstall preserves unavailable descriptors after dirty-view guards.
  Safe startup skips third-party code and themes before evaluation.
- `src/DockviewLayout.tsx` and `src/dockview-layout.ts` render the actual mixed
  central layout through Dockview core and stable React portals. The domain
  tree is authoritative; do not independently persist Dockview state or dispose
  runtimes on its transient remove/add events. Floating/popout/native DnD are
  disabled; pointer and keyboard operations update the domain atomically.
- Session v2 adds plugin tabs/panes and per-workspace plugin sidebars. Preserve
  v1 compatibility and its atomic backup before upgrading the session file.
  Unknown plugin views retain valid state; never interpret them as shells.
- Sessions v1–v6 are read; v6 is written. Atomically preserve the exact legacy session before
  upgrading. Saved `type:"chat"` tabs and chat panes from older sessions are
  dropped silently on load: a split collapses to its sibling, and a workspace
  left empty gets a fresh terminal tab.
- Saved `agent-task` tabs/panes (session v5) and legacy `cli-agent` tabs are
  dropped silently on load like old chat tabs. Session v6 adds `thread`
  tabs/panes `{threadId: null | 32 hex}`; a legacy `taskId` field is ignored.
  Invalid thread ids reject the session without replacing it. Restoration
  never dispatches. Older Lomi refuses v6 (backup kept).
- `src/ai-chat/` owns Chat AI: settings pages, the thread pane
  (`ThreadPane.tsx`, opened from "New chat", `Ctrl+Shift+N`) and the runtime
  store. `src-tauri/src/ai_chat/` stores `app_data/ai-chat/settings.json` and
  `threads.sqlite` under the `storage_guard` owner; API keys live in the
  keyring service `<identifier>.providers`. The API streaming client requires
  HTTPS (loopback excepted), never retries, redacts secrets, and commits the
  dispatch intent before any network access. Threads left streaming across a
  restart become `interrupted`; nothing is replayed.
- CLI providers (every catalog CLI whose `chat` is not `None`) run the CLI installed
  on the system with the user's own login, config and version. Lomi never
  starts a login flow; it reads login state through each CLI's status command
  (`ai_cli_status`) where one exists, and otherwise shows it as unknown with the
  login command. CLI threads share the API thread store and events. On
  the desktop each thread keeps one long-lived CLI process (own process group,
  explicit argv, no shell): Claude Code over bidirectional stream-json with
  `--permission-prompt-tool stdio`, Codex over `codex app-server` JSON-RPC,
  the others over ACP with the arguments, modes and access limits of their
  catalog entry. An access level the agent cannot be held to is refused before
  the send; OpenCode and Kilo get a permission override in the environment of
  their process. Agents name their models only in a session, so the list of the
  last session is cached and "CLI default" is offered before it. The process is reused
  while model, effort, permissions, system prompt and folder stay the same,
  resumes the CLI's own session id when restarted, is killed after 10 idle
  minutes, on thread deletion and on exit. Stop interrupts the turn through
  the protocol and kills the process group if it does not end within 5 s.
  Tool permission prompts appear in the thread (allow, allow for the session,
  deny); unanswered prompts expire at turn end. Read-only Claude threads always
  pass plan mode plus a deny rule for Bash/Edit/Write/NotebookEdit, so the
  user's own default mode never widens them. The Remote Host keeps one headless
  process per send. Assistant messages store tool and reasoning activity
  (`activity`, anchored at UTF-16 offsets of the text) and token usage
  (`usage`) as additive nullable columns of schema version 1.
  Settings → Defaults sets the model, reasoning effort, fallback, permissions
  (read-only by default, edit, full access after confirmation) and workspace
  (project or a private empty folder) for new threads; each thread keeps the
  values it was created with. A new CLI chat shows its access in the composer
  and sets it before the first send. The composer changes a CLI thread's model,
  effort and permissions between replies (full access after confirmation);
  the warm process restarts with the resumed session. Read-only threads also
  deny every write or command prompt inside Lomi, independently of the CLI.
- Edit and full-access CLI turns in a Git work tree are bracketed by hidden
  snapshot commits `refs/lomi/chat/<thread>/<message>/{before,after}` written
  through a private index (never the user's index, HEAD, branches or stash;
  skipped when the repository defines content filters or a snapshot times
  out). The turn's changed files, per-file diffs (`ai_turn_diff`) and an
  explicit, confirmed undo (`ai_turn_undo`, skipping files changed since the
  turn) appear under the reply; deleting the thread removes its refs.
  Folders outside Git use a private shadow repository
  (`app_data/ai-chat/checkpoints/<sha256 of folder>.git`, default excludes
  such as `node_modules/`, skipped above 20,000 files or 200 MB with a
  notice). Git repositories nested in the chat folder (breadth-first, depth
  4, at most 32, heavy folders skipped) get the same refs; the stored
  checkpoint is then a JSON map of repository path to commit (a plain sha
  when there is none), and changes, diffs and undo are routed per
  repository with folder-relative paths. A shadow without
  checkpoints is deleted, otherwise garbage-collected after a thread delete;
  shadows of folders that no longer exist are removed at startup.
- The composer is a Tiptap editor (plain-text contract: chosen `@` files and
  `/` commands show as pills and serialize to `@path` / `/name`). It offers
  `@` file mentions from `ai_thread_files` (Git
  `ls-files` or a bounded walk of the thread folder), persists drafts per tab
  in webview storage, and queues messages sent during a reply; the queue is
  sent in order after the reply ends, pauses after Stop, and is not kept
  across restarts. While a Claude Code or Codex reply runs, Enter steers the
  message into the running turn (`ai_thread_steer`; Claude stdin user line,
  Codex `turn/steer`) and Alt+Enter queues it; unsupported agents queue.
  Claude runs with `--replay-user-messages`: a steer replayed before the
  `result` joined the turn, one replayed after it queued a second turn whose
  text continues the reply; only a steer never replayed drops the process.
  `/` lists the agent's commands (`ai_thread_commands`: Claude initialize
  list, ACP `availableCommands`, Codex `compact` via `thread/compact/start`)
  plus Lomi's local `/new`; the last list per agent and project is cached in
  the chat database (`command_cache`), so new chats show it before a session
  starts.
- Agent questions (Claude `AskUserQuestion`, Codex `requestUserInput`) render
  as answer cards. Codex initializes with `experimentalApi` and runs
  read-only turns in plan mode (`collaborationMode`), the only mode in which
  it asks questions (`ai_thread_answer`); answers are validated against the
  asked ids and secret answers are never stored. Reopened views attach to a
  running turn (`ai_thread_attach`) instead of polling; threads load in pages
  (`ai_thread_snapshot` limit, `ai_thread_messages_before`). Failed replies
  carry `error_kind` (auth, rate_limit with `retry_at_ms`, network,
  missing_cli, context_length, other) for tailored actions and an opt-in
  automatic resume that lives in a module store (`auto-resume.ts`) and fires
  even when the pane is closed. Retrying a reply whose message had files
  sends fresh copies (`ai_attachment_copy`, same thread only). Notice activities report a lost session context, an
  unavailable undo checkpoint, steers and compaction. Undo can target chosen
  files; files touched by the agent's edit tools are preselected. Thread run
  state (`ai_threads_status`, event `ai-thread-status`) drives tab (also
  split terminal tabs) and sidebar dots and OS notifications (generic title,
  no message text, gated by the notification settings). On macOS a clicked
  chat notification focuses the window and opens the thread
  (`mac-notification-sys` with `wait_for_click`, event `ai-thread-reveal`).
- "Edit from here" on a user message (`ai_thread_rewind`, confirmed in a
  dialog, refused while a reply runs) deletes that message and everything
  after it, optionally undoing later turns' file checkpoints newest first,
  and returns its text and attachment copies to the composer. Assistant rows
  store the agent's own turn id (`native_turn`: Claude message uuid, Codex
  turn id); the next send resumes Claude with `--resume-session-at` and
  Codex with `thread/revert`. Agents or turns without one (ACP, older rows,
  a failed revert) start a new session that receives the kept conversation
  as bounded text. API threads rebuild their context from the database.
- The thread pane calls chats through `src/ai-chat/chat-backend.ts`
  (`localChat` keeps the native `ai_*` commands and `ai-chat-changed`). Chat
  tabs of a remote workspace render the same pane over
  `src/ai-chat/remote-chat-backend.ts`: threads live and run on the Host
  (`chat.*` over the device tunnel, one `chat.subscribe` stream per shown
  thread, mapped to the local stream events by `remote-chat-model.ts`),
  mutations are sent once with an operation id and never replayed, files are
  kept in memory and uploaded with the message, new threads start read-only
  and higher modes follow the device's grants. Controls the Host chat API
  lacks are hidden through `supports` until the Host carries them (rewind,
  steer, `/` commands, `@` mentions, file drops, provider moves, usage).
  Remote chat tabs are never persisted.
- The model picker of a CLI chat lists every CLI provider. Sending with
  another CLI moves the thread to it: the engine clears the native session
  and the new agent receives the conversation so far as bounded text, as
  after a rewind. API and CLI chats never move to the other kind.
- `src/ai-chat/ThreadMessages.tsx` names each step in words ("Read …",
  "Ran …") and folds two or more finished ones into a summary
  (`stepCounts` in `activity.ts`); failed steps and waiting approvals stay
  visible. One live line under a running reply shows its state and time.
- Chat history opens as a searchable popover (`ThreadHistory.tsx`), and a new
  chat lists the most recent ones under the composer. It is scoped to the
  workspace: threads store `workspace_id` and
  `ai_threads_list` returns that workspace's threads plus legacy threads
  without one. "New chat" asks for confirmation when the current chat has
  messages.
- Chat attachments (images, PDF, UTF-8 text; ≤10 per message) are copied into
  `app_data/ai-chat/attachments/<id>.<ext>` through the native picker, window
  file drops or pasted images, and bound to the user message on send. API
  requests embed them per provider format; CLIs get their paths plus
  `--add-dir` (and `--image` for Codex). Unsent files are pruned after 24 h;
  deleting a thread deletes its files.
- `ai_providers_detect` auto-adds installed chat CLIs as providers (once per
  launch, on the Providers page and on Rescan). It only resolves binaries
  (`src-tauri/src/cli_bin.rs`, never spawns). Scans are serialized.
  `autoDetected` in settings remembers added or dismissed CLIs so a removed
  provider is not re-added.
- The former agent runtime (CLI Accounts, durable agent tasks, isolated
  credential homes, pinned native artifacts) was removed. Its data under
  `app_data/agent-runtime/` is intentionally left untouched.
- `src-tauri/src/storage_guard.rs` owns the shared owner lock (`owner.lock`),
  private atomic writes and link rejection used by auth, push, notifications,
  files and Chat AI storage.
- Local dictation (Cargo feature `stt`, off by default; plan in the sibling
  `stt/` folder) records natively with cpal in `src-tauri/src/stt/` and
  transcribes in the `lomi-stt-worker` sidecar, the only binary that links
  `transcribe-cpp`/ggml (`crates/lomi-stt-worker`, outside the workspace, built
  by `pnpm stt:worker`; `tauri.stt.conf.json` adds it and the macOS
  audio-input entitlement). `crates/lomi-stt` holds the engine-free protocol,
  DSP and VAD gate. Audio stays in memory, never on disk, in logs or in the
  inbox; transcripts are not logged. Release builds enable it (`release.yml` builds the worker and passes the
  overlay; see `docs/releases.md`). Windows/Linux also ship
  `lomi-stt-worker-gpu` (Vulkan); the CPU worker takes over when it cannot
  start or the GPU faults. Recording starts only from a local
  gesture in main (status-bar mic, `toggleDictation`); never expose the
  `stt_*` commands to MCP, Remote or browser views. The target is the chat or
  terminal panel active at start. Inserted text is stripped of all C0/C1
  controls; terminals get a bracketed paste without Enter, the composer a text
  node. Escape cancels only during a session. Silence stops a session after
  30 s and every session after 5 min. While main is inactive, a click-through,
  non-activating `stt-overlay` window (`stt/overlay.rs`, events only) shows the
  voice bar; on Wayland it is a layer-shell surface when libgtk-layer-shell
  is installed (loaded at run time), otherwise a regular floating window.
- MCP tools use the shared `lomi-mcp` catalog and native authenticated
  connection; preserve Agent control pairing, grants, cancellation and
  revocation. Browser child views remain excluded by the global trusted-app
  caller check.
- Old Chat AI data on users' disks is intentionally left untouched:
  `app_data/chat-ai/`, `config/chat-ai-preferences.json` and keyring service
  `dev.lomi.desktop.chat-ai`.
- Theme v2 uses raw JSONC, common/light/dark surfaces and scoped resources.
  Keep one effective runtime, native source revisions, cancelable resource
  staging, local previews and scoped filesystem watches. Legacy JSON is a
  bounded data converter only. Reconfigure CodeMirror compartments and retained
  xterm instances from final computed tokens; never reset editor history or PTYs.
- `src/keybindings.ts` defines shortcut actions, defaults, and validation;
  `src/KeybindingsProvider.tsx` shares them across the main view.
  `src/KeybindsSettingsPage.tsx` edits them on the Keybinds page, which lists
  only assigned shortcuts and adds others through Add keybinding. Shortcut recording
  bypasses workspace command capture; the close shortcut closes the Settings
  sheet and tab cycling leaves it.
  The same preferences persist the optional focus-follows-pointer mode.
  `src/usePointerFocus.ts` focuses panels for typing, paste, and shortcuts;
  preserve dialogs, ordinary form fields, dragging, and input composition.
- `src/terminal-preferences.ts` validates terminal appearance overrides and bounded
  behavior settings; `src/TerminalPreferencesProvider.tsx` synchronizes them across
  windows. Settings → Terminal owns writes to `terminal-preferences.json` through
  `src-tauri/src/terminal_preferences.rs`. Apply changes to live and hidden xterm
  instances without restarting PTYs; unset appearance options inherit the theme.
  Terminal colors come only from the active theme (`--terminal-*` tokens);
  legacy `appearance.colors` overrides are kept in the file but not applied.
- `src/BrowserPane.tsx` provides browser controls; `src/browser-runtime.ts` positions
  native child webviews and retains them across tab/workspace switches and docking.
  `src-tauri/src/browser.rs` uses the system Tauri engine, with a GTK overlay on Linux.
  `src-tauri/src/browser/servers.rs` discovers local HTTP listeners for address
  suggestions; probe only loopback addresses and keep discovery in the main view.
  Stream confirmed addresses without waiting for other probes; share the last results
  and the in-flight scan across browser panels in `src/browser-runtime.ts`.
  Restore addresses lazily; close webviews only when their last panel is removed.
  Browser pages have a separate storage profile and no application command privileges.
  Their only IPC permission reports events for their own browser panel. Scope native
  capabilities by webview label: child browser views share the main window. Extract
  `Window`, not `WebviewWindow`, in commands because main contains multiple webviews;
  preserve the caller webview check in the application invoke handler.
- xterm.js renders terminals; `src/terminal-runtime.ts` owns their lifecycle and
  streaming independently of React. Rust `lomi-terminal` (attended mode) owns native processes.
- `src/CliIntegrations.tsx` offers missing titlebar, MCP, and supported notification
  integrations in the status bar for local macOS/Linux CLI processes. Explicit
  clicks authorize native process-scoped configuration; each suggestion has its own
  dismissal scoped to the CLI and feature for the native app process. Settings lists the CLI catalog and installs MCP per supported client or in bulk.
  One catalog owns what each CLI can do (`lomi-remote/crates/lomi-cli-usage/src/catalog.rs`:
  commands, process names, releases, MCP shape, signals, chat, titles, quota);
  never add a per-CLI list elsewhere. `src/cli-agents.ts` holds names and marks and
  `pnpm cli:sync` copies them to Remote Web and Mobile. `docs/cli-compatibility.md`
  is generated from the catalog and explains how to add a CLI. `cli_mcp.rs` and its
  YAML adapter write the formats and own the configuration paths. Preserve
  capability gating and manual-only clients.
  `cli_titles.rs` resolves the process configuration; `cli_config.rs` preserves
  other settings, revisions, and backups. `cli_mcp.rs` registers the app's headless
  `--mcp` entry point with a pinned signing key for authenticated broker discovery.
  Pairing grants remain connection-scoped. The `--agy-terminal-title` entry point formats
  agy's supplied JSON state, reading current conversation names from its local
  annotation files without starting the GUI or reading transcripts. Never
  configure a CLI silently or restart it automatically.
- `src/CliUpdates.tsx` shows an "update available" notice in the status bar for
  outdated agent CLIs. `src-tauri/src/cli_updates.rs` runs `<cli> --version` and
  compares it with the latest version from the source in the catalog: npm
  (`registry.npmjs.org`), PyPI, the latest GitHub release or the vendor's own
  feed; only the package name is sent.
  Homebrew installs (`Cellar`/`Caskroom` paths) use `brew outdated --json=v2`
  instead, so freshness depends on brew's local tap state. The update command
  follows the canonical install path (brew, native self-updater, npm, pnpm, bun,
  pipx, uv); an unknown installer is reported without an Update button. Vendor and
  GitHub versions are not compared with registry installs. Results are cached for 6 hours.
  Updating is user-initiated: Update opens a new terminal tab and types the
  command there; Lomi never updates a CLI silently.
- `src/NotificationCenter.tsx` exposes the local notification inbox from the
  titlebar account menu for signed-in and signed-out users. New arrivals
  also show as toasts in the work area's top-right corner (`src/toasts.tsx`,
  history stays in the inbox); the signed-in avatar shows an unread count capped at `9+`, and the
  Workspaces hierarchy shows green dots for unread terminal notifications.
  Optional persisted pane IDs follow current panel ownership across moves and
  renames; application alerts and legacy items without IDs have no workspace
  dot. The titlebar and sidebar share one revisioned inbox snapshot. Signed-out
  counts appear inside the menu. Reading and dismissing entries
  are explicit actions. The inbox footer clears all entries, including unread
  ones, only when clicked. `src-tauri/src/notifications.rs` persists a bounded,
  versioned inbox independently of the workspace session and OS alert delivery.
  Subscribe before loading and accept only current revisioned snapshots. Agent
  notification preferences gate recording and delivery; focused-window events
  still enter the inbox, while system alerts are requested in the background.
  Application, Android and MCP operational alerts use the same persistent inbox,
  independently of agent preferences or sign-in. They never create Android error
  banners. Recovery and settings actions live in inbox
  entries; session recovery still requires an explicit successful save before
  autosaving resumes. Form validation and approval dialogs keep local feedback.
- `src/AgentUsage.tsx` observes the existing terminal-context stream and shows
  each active CLI provider's icon and remaining account quota beside the
  titlebar account/settings control. Show one summary per provider using its
  tightest remaining quota across sessions; the menu groups details by CLI account
  using opaque native keys and keeps unknown identities separate.
  Native `cli_usage.rs` verifies owned CLI processes; the shared readers in
  `lomi-remote/crates/lomi-cli-usage` (also used by the Host) read existing credential stores
  or verified read-only CLI reports, and shares bounded requests with scoped
  caching. Keep credentials out of webviews; never initiate CLI login or infer
  subscription quota from transcript tokens. Antigravity uses its version-gated
  native `/usage` report without an agent turn. Every percentage and progress
  fill shows remaining quota: 100% available, 0% exhausted. Normalize provider
  reports in native readers. Unsupported agents remain visible
  with an explicit availability status. `src-tauri/src/cli_usage.rs` owns
  availability and qualification checks. A selected remote workspace shows the
  Host's usage instead (`src/RemoteAgentUsage.tsx`, `cli.usage` polled every
  15 s while visible, `workspace.read`): CLIs in its Host terminals, its running
  chat turns and its open chat panes, labelled with the Host name; Keychain
  access is never requested for a Host.
- Anthropic rate-limits its usage endpoint and answers with `retry-after: 0`.
  Keep Claude usage cached for three minutes, never retry sooner than the
  backoff, and keep `cliUsageStaleAfterMs` (and `STALE_MS` in `remote-web`)
  above that cache time.
- Windows has no foreground process group, so a terminal's CLI is the first
  known agent in the process tree below its shell. CLIs inside WSL and
  Antigravity usage are not covered there.
- On macOS, passive CLI credential reads keep Keychain interaction disabled.
  Claude Code rewrites its item through `/usr/bin/security`, which resets the
  item's access list to that tool; when the silent native read is denied, read
  it through `/usr/bin/security` with a short deadline and no interaction.
- `src-tauri/src/shell.rs` discovers shell environments and quotes dropped paths;
  `src-tauri/shell/` contains integration hooks. Do not edit user shell profiles.
- `src-tauri/src/files.rs` handles file access and session saving;
  `src-tauri/src/files/search.rs` searches scoped text with bounded results and
  cancellation. `src-tauri/src/files/operations.rs` handles explicit Explorer
  mutations, serialized with editor saves. `src/explorer-model.ts` updates paths
  and closes removed views; migrate shared editor aliases before retaining the
  updated session, preserving dirty text and undo history across renames.
  `src-tauri/src/git.rs` handles Git through argument-based CLI calls.
  `src-tauri/src/git/manage.rs` answers `git_overview` (branches, tags, stashes,
  remotes with credentials removed) and runs every branch, tag, remote, stash,
  merge, rebase and reset step behind the one `git_action` command; its actions
  carry full object ids or validated names, and stash and undo refuse a stale id.
  `src/SourceControl.tsx` lists the project's repositories and offers `git init`
  when there is none; `src/GitRepository.tsx` shows one of them as Changes,
  History and Branches above a bar with the branch and one button that suggests
  the next step (`syncStep` in `src/git-model.ts`). Changes is one list with a
  checkbox per file, then that bar, the message and Commit; with nothing ticked
  Commit takes every file. Undo appears only for a commit that is still local
  (`canUndoCommit`) and returns its message. Actions that can lose work ask
  first through `src/GitDialog.tsx`; failures stay in the panel with advice from
  `gitErrorHint`. Remote workspaces lack the `gitManage` feature and show only
  what their Host supports.
  `src/FileDiff.tsx` opens Source Control comparisons in separate read-only tabs.
  `src-tauri/src/git/diff.rs` provides full-file context, including new and deleted
  files, with explicit binary and size-limit notices. Diff tabs do not own shells
  or editor buffers and restore by loading fresh comparisons.
  `src-tauri/src/git/history.rs` provides paginated history and commit details.
  History and commit tabs are read-only; merge diffs use the first parent.
  Explorer, Source Control, `FileDiff` and `CommitDetails` call the workspace
  through `src/workspace-backend.tsx` (`localBackend` keeps the native commands).
  A remote workspace renders the same views over `src/remote-backend.ts`, which
  maps paths to the Host's `files.*` entry ids and Git calls to `git.*`
  repository ids and state tokens; controls the Host protocol lacks are hidden,
  files open in a read-only preview tab, and mutations are never replayed.
  On non-Unix builds, rebase pulls require no untracked or ignored paths until
  filesystem-equivalent path identity is qualified; move, remove, or commit
  those files, or use merge pull. Merge pull refuses ignored-file overwrites.
- Android is an explicit built-in tab/pane with a device UUID, no PTY or shell.
  `src/android/service.ts` connects domain references to a lazily imported runtime;
  `AndroidPane.tsx` and `AndroidSettingsPage.tsx` are separate lazy entry points.
  Retain the domain across docking and workspace changes. Never stop a phone on
  React unmount or a transient Dockview remove/add. Prepare last-view removal
  after existing guards, stop the device, then modify the current domain without
  restoring an old snapshot. Cancelled removal retains descriptors and leaves
  stopped devices stopped. Restore descriptors with lazy starts on first visit.
- `src-tauri/src/android/` owns SDK/AVD files, private Java, processes, ports,
  credentials, versioned preferences/devices and one interprocess directory lock.
  Its empty application state performs no Android filesystem scans, timers or
  process startup. Settings exposes management, while runtime/input uses the
  workspace; all commands require the trusted main webview. Use `Window` and retain
  the global caller guard excluding browser children. Paths and process identity
  are always resolved natively from device IDs.
- Android installation uses the pinned direct CLI with `--no-metrics`, isolated
  Android homes and a private JRE. Journal publication of directories and manifests,
  verify archives and installed artifacts, preserve one previous working tool copy,
  and require explicit provider consent. Images referenced by any device remain
  immutable even when stopped. Device creation uses private Java's AvdManagerCli;
  desired hardware changes apply after Stop, while image changes require a new
  device. Wipe/delete require the exact device name and preserve other AVDs.
  Maintenance only cleans bounded owned caches/staging/logs, never device data.
  Preserve the pinned CLI's empty cache lock inode while pruning old bundles;
  reject a symlink or unexpected contents in its place.
  Corrupt metadata remains preserved for explicit recovery with revision checks.
- One native actor owns each Android child through coalesced Start, readiness,
  cancellation and confirmed exit. A failed Stop retains the child and disallows
  a second process. Boot preparation is queued to bound peak resource use.
  Cold Stop uses same-transport guarded ADB `sync` and Android shutdown before
  reaping; emulator gRPC shutdown alone lost unsynced writes in the native trial.
  Recovery additionally checks executable, OS creation/boot identity, the owned
  AVD and authenticated gRPC before stopping a surviving process. Never signal a
  recovered PID alone, kill a shared ADB server or launch an ordinary ADB client
  that could replace an incompatible server. Rust's bounded smart-socket transport
  verifies the device and private generation on the same connection as each action.
- Android transport uses one authenticated gRPC screenshot source and one binary
  destination per device, shared by visible canvases outside React state. macOS
  and Linux use Tauri Channel; Windows prefers a bounded read-only WebView2
  SharedBuffer per frame and falls back only when that interface is unavailable.
  Close each native mapping after posting and release its JavaScript mapping
  after synchronous drawing or cancellation. Bind delivery to the trusted main
  document generation; navigation cancels streams without initializing Android.
  Frame v4 carries process UUID, independent subscription epoch, sequence,
  dimensions and rotation. Keep one pending IPC frame and one latest Rust frame.
  Native Linux x86_64 explicitly opts into lossless RLE32 (encoding 2) in the
  existing bounded v4 packet with its 68-byte header. Little-endian u32 control
  words use the high bit for repeats and the lower 31 bits for pixel count;
  repeats of at least four equal pixels carry one RGBA word, while literal runs
  carry their RGBA words. Require an encoded payload at most 7/8 of raw RGBA and
  a smaller wire packet; otherwise send raw encoding 0. Subscribers without the
  RLE32 argument retain legacy deflate/raw negotiation. The deflate fallback
  uses DecompressionStream with bounded 4096-byte input chunks. Validate header,
  generation, epoch, dimensions and output bounds before drawing; reject packet
  aliasing, cancel retired decodes, and reuse decoded storage only within its
  stream after drawing. IPC budget counters retain logical raw bytes.
  Stale ACK/unsubscribe cannot affect a replacement epoch. A two-second missing
  ACK cancels the source; Windows UI delivery has its own two-second deadline.
  Pace frames on a fixed 30 Hz schedule with missed ticks skipped, retaining
  only the latest waiting source frame. Hidden views and native main-window minimization cancel
  image transfer without stopping Android. Release renderer resources on unmount.
  The qualified source budget is 921,600 RGBA pixels at 30 FPS, at most 1280
  on either edge, with retained renderer resources: Canvas2D on native Linux
  x86_64 and WebGL elsewhere. Hardware display dimensions
  are separate (at most 4096 per edge and 8,294,400 pixels); preserve the SDK
  profile's resolution and density while scaling the preview at its source.
  Zoom and scroll belong to each retained domain view, not the device or React
  mount. Do not save scroll offsets from detached or zero-sized hosts during
  cleanup: Dockview can remove a portal before React teardown, and WebKit then
  reports zero instead of the last visible position.
  100% means preview pixels; offer actual-size wording only when the
  complete hardware display fits the preview budget. Explicit screenshots
  use a separately bounded full-resolution PNG response, never the frame IPC.
  Render the largest visible view at source resolution before sharing its canvas.
  Native Linux x86_64 uses a Canvas2D primary with synchronous putImageData over
  a clamped view of frame pixels, then drawImage from that full-resolution primary
  canvas into secondary views. Other hosts retain WebGL. Secondary framebuffers
  may match their physical display size. Never copy a
  downscaled framebuffer into a larger view or confuse framebuffer and source
  dimensions when reporting transport measurements.
  Android's catalog normalizes multiple provider tags (including 16 KB pages),
  filters preview/codename tracks and preserves numeric minor API levels.
  Installed source.properties may encode a decimal AndroidVersion.ApiLevel;
  preserve its minor component and reject conflicting separate minor metadata.
  Sort stable images newest first and explain Play Store, Google APIs and AOSP;
  disable incompatible phone/image combinations before native validation.
  Keep foldable and resizable hardware out until changing displays are handled.
- Android input has one ordered native focus lease across devices. Release keys,
  touches and composition on blur; preserve application shortcuts and normal form
  fields. Direct Unicode/IME uses the explicitly disclosed bundled keyboard in
  `src-tauri/android-input/`; clipboard transfer occurs only for intentional Paste. The selected guest IME
  writes the guest clipboard and invokes its Paste action in order; normal typing
  does not use the clipboard. Confirm its authenticated readiness after selection. APK and
  screenshot commands use native file dialogs, never arbitrary webview paths.
  Keep the IME signing key in persistent private development/signing storage,
  outside Git and disposable trial directories. Preserve its certificate across
  updates and regenerate the artifact manifest after rebuilding the APK.
  Preserve the byte-sensitive Git attributes for IME sources, protobuf and
  provider licenses; Windows line-ending conversion must not change their hashes.
  Settings sends expiring, acknowledged open intents to the workbench; closed setup targets
  are not recreated or redirected into another workspace.
- `src/i18n.ts` translates the interface (English source; Polish, German,
  Russian, Ukrainian, Italian, Spanish in `src/locales/`). The first launch
  follows the system language, falling back to English; Settings → General
  switches it live. Every new user-visible string goes through `t()`/`tp()`
  with an English literal key; run `pnpm i18n:check` and add translations
  for all languages. See `docs/i18n.md` and `docs/i18n-glossary.md`.
- `src/GeneralSettingsPage.tsx` (Settings → General, the default page) switches
  the CLI-first/Chat-first workflow and the default parent folder for new and
  cloned projects. Both are stored in webview storage next to onboarding state.
- `src/project-sources.tsx` lists project sources (New project, Local folder,
  Git URL, GitHub repository) on Welcome, in the project menu and behind the
  Workspaces "+" (where Local folder keeps the add-workspace flow), and creates
  or clones into a chosen parent folder. `src-tauri/src/project_sources.rs`
  runs `git init`, `git clone` (validated URL, no prompts) and the user's
  installed `gh` CLI. GitHub is offered only when `gh api user` succeeds;
  Lomi never starts `gh auth login`. One clone runs at a time in its own
  process group; cancel or failure removes the new target folder.
- `src/application-close.ts` is shared by window close, updater installation and
  plugin restart: block new Android starts/mutations, finish existing guards, save
  the current session, settle the installer and stop owned phones before exit.
  Errors or cancellation release preparation after operations settle, preserving
  the directory lock and descriptors. Native Exit cleanup is only an emergency
  fallback. Closing the Settings tab does not cancel consciously started installation.
- Android is a production feature with a lazy backend and native bindings.
  Native commands gate installation, device creation/wipe, open intents and Start
  on the toolchain qualification flag; Read, Stop and recovery remain available.
  The Windows launcher owns a separate QEMU child, so qualify both process
  identities and cleanup before enabling it. Linux x86_64 is enabled; Intel Mac
  remains unverified, and the comparable GPU budget is unresolved. Keep the
  one-phone budgets at +0.5 CPU cores, +128 MiB application/webview memory,
  111 MB/s IPC and 24–30 FPS under animation. Thirty-minute runs must not show
  sustained memory growth, and p95 input-to-image latency targets 150 ms.
  Keep downloaded tools/AVDs, credentials and user license acceptance outside Git.
- pnpm manages frontend dependencies; Cargo manages Rust dependencies.
- `src/Updater.tsx` checks signed GitHub release metadata after startup and on
  requests from Settings → About. `src-tauri/src/updater.rs` detects Linux update
  instructions and routes manual checks to the main view. Windows/macOS install
  only after the close guard and session save succeed; Linux only shows external
  update instructions. Keep updater installation permissions scoped to the main
  webview on Windows/macOS, preserve Tauri's restart exit code on macOS, and never
  commit the updater private key. Publish complete signed releases with `latest.json`.
- `src-tauri/tauri.conf.json` connects Vite to Tauri and configures the window.
- AppImage AppRun and GTK hooks must preserve backend selection and explicit
  `GDK_BACKEND` overrides. Keep the Tauri CLI pinned to the bundler with the
  refreshed GTK hook.
- `src-tauri/capabilities/` defines the native commands available to the frontend.
- `src-tauri/src/main.rs` contains a startup workaround for WebKitGTK's Wayland
  Error 71 on NVIDIA. Keep it scoped to that environment, preserve explicit user
  overrides, and set the process environment before Tauri starts GUI threads.
  `linux_graphics.rs` also defaults `WEBKIT_SKIA_ENABLE_CPU_RENDERING=1` and,
  on WebKitGTK older than 2.54 only, `WEBKIT_DISABLE_COMPOSITING_MODE=1` for the
  same loaded-NVIDIA-module Wayland candidate (on 2.54 non-compositing mode
  leaves the transparent window blank). This is a process-wide WebKit page policy, not Android-only. Preserve
  every caller value, including empty, `0` and non-Unicode values. Keep the
  DMA-BUF compatibility opt-in, Nouveau Kopper and explicit-sync policies
  independent. A separate Nouveau X11 candidate defaults only
  `WEBKIT_DMABUF_RENDERER_FORCE_SHM=1`: require nonempty `DISPLAY` and a resolved
  Nouveau `renderD` driver binding. With nonempty `WAYLAND_DISPLAY`, require
  `x11` first in an explicit `GDK_BACKEND` list; a Wayland-first list or wildcard
  must not qualify. Without a Wayland display, accept an unset backend or an
  explicit list containing `x11` or `*`. Preserve all caller values for this
  setting too. Any present `WEBKIT_DISABLE_DMABUF_RENDERER` value suppresses
  this default, including `0`, empty and non-Unicode values. WebKitGTK 2.54's
  shared-memory transport skips GBM while retaining GPU compositing; this switch
  is absent from WebKitGTK 2.42/2.48, so those versions are not qualified by it.
- On Linux, only the built-in Lomi theme may use an opaque WebView background
  after confirming an opaque, square shell covers the viewport. Keep custom
  themes transparent. Clear the WebView background before changing theme CSS
  or restoring a preview, and serialize later updates through the native theme
  queue with generation checks. Preserve the native window's startup behavior.
- On Windows, closing the main window runs the shared guarded quit flow. macOS
  and Linux retain close-to-background behavior. `windows_instance.rs` elects
  one GUI process per application identifier and Windows session before native
  services start; subsequent launches reopen it once the frontend is ready.
  Headless CLI entry points remain independent. Release ownership after Exit
  cleanup so Tauri can start a replacement process during restart. Linux uses
  `linux_instance.rs` and the pinned single-instance plugin to elect one GUI
  process per application identifier on the session bus before native services
  start. Relaunches coalesce until frontend readiness, then present the existing
  main window without recreating its webview or PTYs. Keep D-Bus ownership through
  final Exit cleanup. Before initializing services, the next Linux primary waits
  up to five seconds for an existing Agent runtime owner lock to retire; probe it
  without creating storage. `external_files.rs` retains OS
  file-open requests until the restored frontend acknowledges them. Launchers
  resolve relative paths against their own working directory before forwarding;
  macOS receives document URLs through `RunEvent::Opened`. File requests select
  an existing editor or open a file tab in the deepest matching local project,
  falling back to the file's parent folder without starting a terminal. Keep
  system file associations optional and preserve the user's default apps.
- `src-tauri/src/macos/traffic_lights.rs` caches weak native window references.
  Do not query or clone Tauri window dispatchers on every main-loop iteration:
  doing so can wake that same loop and consume a CPU core while idle. Remove
  cached entries when their native window is destroyed.
- Commit `pnpm-lock.yaml` and `src-tauri/Cargo.lock` when dependencies change.
  Do not add lockfiles from other JavaScript package managers.

## Scope and simplicity

- Implement the smallest complete solution for the requested milestone.
- Avoid overengineering: do not add speculative features, premature abstractions,
  generic frameworks, unused dependencies, or infrastructure for hypothetical needs.
- Prefer straightforward code and the existing stack. Extract shared code only
  when real duplication or current complexity justifies it.
- Do not prebuild editors, AI integrations, remote services, or additional
  settings before the corresponding feature is requested.
- Keep changes focused. Do not mix unrelated refactors into a task.
- Add native commands, plugins, and permissions only when a current feature needs
  them, and grant only the access that feature requires.

## Terminal and persistence invariants

- Keep terminal output outside React state. Send binary output directly through
  Tauri channels and acknowledge it after xterm parses it. Preserve bounded flow
  control, ordered input/output, and the ordered end-of-stream marker.
  Local PTY readers must not wait for Remote queue capacity. A full observer
  queue must invalidate only the affected Remote generation, preserving local
  output and the existing fail-closed recovery fences.
- Switching tabs or workspaces must not restart running PTYs or stop parsing
  their output. Release hidden WebGL renderers and dispose closed PTYs.
- Preserve WebGL initialization and context-loss fallback. Do not impose an
  arbitrary tab cap; retain bounded scrollback and command metadata.
- Select the DOM terminal renderer before attaching terminals when Linux
  WebKit compositing is disabled. Preserve explicit graphics overrides and
  the WebGL path on other configurations, including its font readiness gate.
- Inspect terminal processes outside the terminal registry lock and off the
  native event loop. Keep context polling single-flight. Session reads, lock
  waits, backups and atomic writes also run off the native event loop; final
  close/publication guards must await an in-flight recovery save.
- Shell commands, control keys, terminal escape sequences, and Unicode must pass
  through without speculative interpretation or automatic command execution.
- Dropped paths must use the selected shell's quoting rules, including WSL path
  translation. Never append Enter when inserting a dropped path.
- Restore layouts and working directories with fresh shells when tabs are first
  visited. Never replay commands or claim to restore live processes or output.
- Serialize session saves and replace the layout file atomically. Preserve an
  unreadable or unsupported saved session until the user chooses recovery.
- Retain dirty file buffers and undo history across tab and workspace switches.
  Closing their final view, deleting their workspace, or exiting must offer
  save/discard/cancel. Failed saves must retain edits and prevent save-and-close.
  External changes may reload clean buffers; dirty buffers require an explicit
  reload or overwrite choice. Session restoration loads fresh file contents,
  not unsaved editor buffers. Preserve encodings, line endings, and permissions.
- Capture configured application shortcuts before xterm forwards input to the
  PTY. Ctrl+D opens a panel in the current tab (inside a file editor it selects
  the next occurrence instead); Ctrl+W closes the active panel.
  Unassigned keys, composition, and ordinary form editing must remain intact.
- Persist shortcuts separately in `keybindings.json`, apply changes across
  windows without restarting terminals, and preserve invalid settings until
  explicit recovery. Prevent conflicting shortcut assignments.
- Keep project, editor, Git, terminal and settings commands restricted to the
  trusted main webview, excluding native browser children even though they share
  its window. Settings writes and explicit approval controls now run in main;
  preserve broker permits, revisions, expiry and explicit consent. Selecting a
  tab never grants authority or approves a pending operation. Settings does not
  own native window controls or a separate zoom setting.
- Git mutations must follow an explicit UI action. Preserve the user's identity
  and exact commit text; never silently stage, commit, push, or add attribution.

## Language and comments

- Keep this entire `AGENTS.md` file in English.
- Write all code comments and documentation comments in English.
- Comments must be technical and refer directly to the code: explain behavior,
  constraints, invariants, non-obvious decisions, or platform-specific workarounds.
- Do not add filler, narration of the task, obvious restatements of the code,
  promotional text, or AI attribution to comments. Omit unnecessary comments.

## Appearance

- Lomi is the default built-in theme, defined in `themes/lomi.json` and the
  matching startup tokens in `src/theme/baseline.css`. It follows Lomi Brand
  Guidelines 4.0: Terminal Night neutrals, Agent Violet and Signal Lime, with
  bundled Mona Sans (interface) and Geist Mono (code, terminals, labels).
  Signal marks primary actions and live states only; selection stays neutral.
  Navigation chrome shares the window background and the central stage is a
  raised rounded surface. See `docs/desktop-theme.md` for the workbench
  hierarchy, Welcome and first-run onboarding.
- Lomi is the only built-in theme, selected with `active: null`. It is read-only
  and duplicable into an editable local package.
- Reuse semantic tokens instead of inventing additional colors. Built-in themes
  must work offline without files from the source brandbook or design system.
- Follow system appearance by default, including startup and live changes.
  Persist manual Light/Dark overrides separately from the selected theme.
  Explicit theme appearances take precedence; adaptive themes inherit the
  chosen mode. Keep native windows transparent so CSS paints the background
  once. The app icon source is `public/Lomi.icon`; run `pnpm icon:generate` on
  macOS with Xcode 26+ after editing it. Commit the generated desktop icons and
  `public/app-icon.png`. See `docs/app-icons.md` for appearance and packaging checks.
- User-selected themes may override the default appearance through versioned
  `theme.jsonc` files, scoped local assets, JSON styles, and optional CSS.
  `src/theme/format.ts`, `src/theme/runtime.ts`, and `src/ThemeProvider.tsx` own theme
  validation and live application; `src-tauri/src/themes.rs` owns theme folders,
  the resource protocol, and atomic preferences. Keep the last working theme
  after load failures, and preserve invalid files until explicit recovery.
- The application must work without access to the original local theme file.
  Keep the selected colors in the repository; do not read that path at runtime.
- Keep the initial interface minimal and usable at the configured minimum window
  size. Use semantic HTML and preserve readable contrast.
- Keep terminal pages free of permanent pane toolbars and environment selectors,
  except for the centered terminal title and its maximize/restore control.
  Search, command input, command blocks, and environment selection are shown
  only when requested through their configurable shortcuts.

## Development and validation

- Install dependencies: `pnpm install --frozen-lockfile`.
- Start the desktop app: `pnpm tauri dev`. Use `pnpm tauri:dev` to run it as
  Lomi Dev (`dev.lomi.desktop.dev`, from `src-tauri/tauri.dev.conf.json`) next
  to an installed Lomi; it keeps separate application data, locks and session.
- Local Remote stack (debug builds only): pin the five `LOMI_HOST_*` values to
  `https://localhost:<port>` origins at build time and set
  `LOMI_DESKTOP_DEV_EXTRA_CA` to an absolute PEM path at run time
  (`src-tauri/src/dev_ca.rs`). The CA is only added to the system/web roots
  for account HTTP and the relay link; a bad path fails closed. Release builds
  contain neither the loopback port rule nor the CA code.
- Start only the browser frontend: `pnpm dev`.
- Check TypeScript: `pnpm check`.
- Check frontend/document formatting: `pnpm format:check`.
- Build the frontend: `pnpm build`.
- Check Rust: `cargo check --manifest-path src-tauri/Cargo.toml --locked`.
- Check Rust formatting: `cargo fmt --manifest-path src-tauri/Cargo.toml --check`.
- Check Rust lints:
  `cargo clippy --manifest-path src-tauri/Cargo.toml --locked -- -D warnings`.
- Build the desktop executable: `pnpm tauri build --no-bundle`.
- Build platform installers: `pnpm tauri build`.
- Run checks appropriate to the changed code. For UI changes, inspect the rendered
  result and state which operating systems were verified.
- Report what was verified and any checks that could not run. Never claim a check
  passed unless it actually ran successfully.

## Commit and GitHub conventions

- Use English for commit subjects, commit bodies, pull request titles, and pull
  request descriptions.
- Use this subject format for every commit and pull request title:
  `type(scope): short imperative summary`.
- Use a lowercase type and scope. Allowed types: `feat`, `fix`, `docs`, `style`,
  `refactor`, `test`, `build`, `ci`, `chore`, and `perf`.
- Choose a short scope that identifies the changed area, such as `app`, `ui`,
  `rust`, `deps`, or `repo`.
- Keep the subject at most 72 characters, without a trailing period. Use an
  imperative verb such as `add`, `fix`, or `remove`.
- Each commit should represent one coherent change.
- After a blank line, include a short body explaining what changed and why, then
  a `Validation:` section listing the checks and their results. If checks were
  not run, state that and give the reason. Wrap body text at about 72 characters.
- Describe breaking changes in a `BREAKING CHANGE:` footer when applicable.
- Never add an AI agent as an author or co-author. Never add an AI
  `Co-authored-by:` trailer, agent signature, or "generated by" attribution to
  commits or pull requests. Preserve the user's configured Git identity.
- Use `.github/pull_request_template.md` for pull request descriptions. Describe
  the final behavior, its reason, and actual validation results. Link an existing
  issue when relevant; do not invent issue numbers.

Example commit:

```text
feat(app): initialize the desktop foundation

Add a Tauri window and an empty React workspace using the Lomi palette.
Keep the first milestone small so ADE features can be added incrementally.

Validation:
- pnpm build: passed
- cargo check --manifest-path src-tauri/Cargo.toml --locked: passed
```
