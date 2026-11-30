//! Tauri commands over the shared CLI usage readers (`lomi-cli-usage`).
use crate::{
    cli_titles::{self, TitleCli, TitleProcess},
    files::main_window,
    terminal::Terminals,
};
use lomi_cli_usage::{
    cursor_keychain_authorization_eligible, inspect, inspect_target, UsageResponse, UsageStatus,
    UsageTarget, UsageTargets,
};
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
        crate::cli_bin::resolve(&format!("{cli:?}").to_lowercase())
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

#[tauri::command]
pub async fn authorize_cursor_usage_keychain(
    window: Window,
    terminals: State<'_, Terminals>,
    state: State<'_, CliUsage>,
    target: UsageTarget,
) -> Result<UsageResponse, String> {
    main_window(&window)?;
    let _permit = state
        .cursor_authorization
        .try_acquire()
        .map_err(|_| "A Keychain access request is already in progress.")?;
    validate_cursor_authorization_target(terminals.inner(), &target).await?;
    #[cfg(target_os = "macos")]
    {
        let targets = local(terminals.inner());
        let initial = inspect_target(&targets, state.inner(), target.clone(), true).await;
        if initial.status != UsageStatus::KeychainAccessRequired {
            return Ok(UsageResponse {
                entries: vec![initial],
            });
        }
        let helper = crate::credential_store::authorize_cursor().await;
        // A changed process/environment must not inherit the authorization result.
        validate_cursor_authorization_target(terminals.inner(), &target).await?;
        // Even a successful helper can mean Allow Once. Only the normal no-UI
        // reader determines whether the app now has persistent access.
        let entry = inspect_target(&targets, state.inner(), target, true).await;
        if entry.status == UsageStatus::KeychainAccessRequired {
            if let Err(message) = helper {
                return Err(message.to_owned());
            }
        }
        Ok(UsageResponse {
            entries: vec![entry],
        })
    }
    #[cfg(not(target_os = "macos"))]
    Err("Cursor Keychain access is available only on macOS.".to_owned())
}

async fn validate_cursor_authorization_target(
    terminals: &Terminals,
    target: &UsageTarget,
) -> Result<(), String> {
    terminals.check_title_process(&target.id, target.process)?;
    let process = target.process;
    if process.cli != TitleCli::Cursor {
        return Err("Keychain access can only be requested for a running Cursor CLI.".to_owned());
    }
    let paths =
        tauri::async_runtime::spawn_blocking(move || cli_titles::usage_process_paths(process))
            .await
            .map_err(|_| "Cannot safely inspect Cursor's native account environment.")?
            .map_err(|_| "Cannot safely inspect Cursor's native account environment.")?;
    terminals.check_title_process(&target.id, process)?;
    if !cursor_keychain_authorization_eligible(process.cli, &paths) {
        return Err(
            "This Cursor process does not use the default macOS Keychain account.".to_owned(),
        );
    }
    Ok(())
}

/// Claude Code's OAuth access token for Lomi's own environment (default config dir).
/// Blocking: may run `/usr/bin/security` with a short deadline on macOS.
pub(crate) fn claude_access_token() -> Option<zeroize::Zeroizing<String>> {
    lomi_cli_usage::claude_access_token(&crate::shell::home())
}
