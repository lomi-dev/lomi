//! Tauri commands over the shared CLI usage readers (`lomi-cli-usage`).
use crate::{
    cli_titles::{TitleCli, TitleProcess},
    files::main_window,
    terminal::Terminals,
};
use lomi_cli_usage::{inspect, UsageResponse, UsageTarget, UsageTargets};
use std::{path::PathBuf, sync::Arc};
use tauri::{State, Window};

pub use lomi_cli_usage::CliUsage;

/// Local terminals and chat threads: the app's own processes.
struct LocalTargets(Terminals);

impl UsageTargets for LocalTargets {
    fn is_current(&self, id: &str, process: TitleProcess) -> bool {
        self.0.check_title_process(id, process).is_ok()
    }
    fn chat_executable(&self, cli: TitleCli) -> Option<PathBuf> {
        cli.spec()
            .commands
            .iter()
            .find_map(|command| crate::cli_bin::resolve(command))
    }
}

fn local(terminals: &Terminals) -> Arc<dyn UsageTargets> {
    Arc::new(LocalTargets(terminals.clone()))
}

#[tauri::command]
pub async fn inspect_cli_usage(
    window: Window,
    terminals: State<'_, Terminals>,
    state: State<'_, CliUsage>,
    targets: Vec<UsageTarget>,
    force: Option<bool>,
) -> Result<UsageResponse, String> {
    main_window(&window)?;
    inspect(
        state.inner(),
        &local(terminals.inner()),
        targets,
        force.unwrap_or(false),
    )
    .await
}

/// Claude Code's OAuth access token for Lomi's own environment (default config dir).
/// Blocking: may run `/usr/bin/security` with a short deadline on macOS.
pub(crate) fn claude_access_token() -> Option<zeroize::Zeroizing<String>> {
    lomi_cli_usage::claude_access_token(&crate::shell::home())
}
