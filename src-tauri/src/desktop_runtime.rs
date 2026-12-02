//! The workspace owner is fixed for the lifetime of a desktop process.
//! A failed remote request must never be replayed by the local backend.

pub(crate) const REMOTE_DISABLED: &str =
    "Remote is disabled. Local projects, files, Git, and terminals are available.";

pub(crate) const fn shared_host_enabled() -> bool {
    cfg!(feature = "remote-host")
}

/// The Remote client is built in when the five public Remote pins were set at build time.
pub(crate) const fn remote_client_enabled() -> bool {
    matches!(option_env!("LOMI_HOST_AUTH_BOOTSTRAP_CONFIGURED"), Some(v) if v.len() == 1 && v.as_bytes()[0] == b'1')
}

/// Local workspaces can be shared through the embedded Host when the build carries the Remote
/// pins; the legacy shared-host backend always could.
pub(crate) const fn sharing_enabled() -> bool {
    shared_host_enabled() || remote_client_enabled()
}

pub(crate) fn require_sharing() -> Result<(), String> {
    if sharing_enabled() {
        Ok(())
    } else {
        Err(REMOTE_DISABLED.into())
    }
}

pub(crate) const fn workspace_backend() -> &'static str {
    if shared_host_enabled() {
        "shared-host"
    } else {
        "local"
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeInfo {
    workspace_backend: &'static str,
    remote_client: bool,
}

#[tauri::command]
pub(crate) fn desktop_runtime_info(
    window: tauri::Window,
    webview: tauri::Webview,
) -> Result<RuntimeInfo, String> {
    crate::shared_host::trusted_full_window(&window, &webview)?;
    Ok(RuntimeInfo {
        workspace_backend: workspace_backend(),
        remote_client: remote_client_enabled(),
    })
}

pub(crate) fn require_shared_host() -> Result<(), String> {
    if shared_host_enabled() {
        Ok(())
    } else {
        Err(REMOTE_DISABLED.into())
    }
}

pub(crate) fn require_remote_client() -> Result<(), String> {
    if remote_client_enabled() {
        Ok(())
    } else {
        Err(REMOTE_DISABLED.into())
    }
}

pub(crate) fn shared_host_command(command: &str) -> bool {
    command.starts_with("shared_host_")
}

pub(crate) fn remote_client_command(command: &str) -> bool {
    command.starts_with("remote_core_") || command.starts_with("remote_client_")
}

/// `Err` when the command belongs to a capability this build does not have.
pub(crate) fn command_allowed(command: &str) -> Result<(), String> {
    if shared_host_command(command) {
        require_sharing()
    } else if remote_client_command(command) {
        require_remote_client()
    } else {
        Ok(())
    }
}

/// Old Git records do not retain a trustworthy path scope. Preserve their
/// uncertainty across backend changes without connecting to the former Host.
pub(crate) fn pending_host_git_effect(app: &tauri::AppHandle) -> Result<bool, String> {
    if crate::native_git_effects::pending_host_effect(app)? {
        return Ok(true);
    }
    crate::shared_host::pending_native_git_effect(app)
}

pub(crate) fn ensure_local_git_write_safe(
    app: &tauri::AppHandle,
    root: &str,
) -> Result<(), String> {
    let root = std::fs::canonicalize(root)
        .map_err(|_| "The selected Git repository is unavailable.".to_owned())?;
    if crate::native_file_effects::local_host_effect_conflicts(app, &[root], true)? {
        return Err("A previous Host operation is unresolved. Recover it in a Remote-enabled build before changing this repository.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_owner_matches_the_build_capability() {
        assert_eq!(
            workspace_backend(),
            if cfg!(feature = "remote-host") {
                "shared-host"
            } else {
                "local"
            }
        );
        assert_eq!(require_shared_host().is_ok(), shared_host_enabled());
    }

    #[test]
    fn remote_authority_is_separate_from_local_application_commands() {
        for command in ["shared_host_import_workspace", "shared_host_rpc"] {
            assert!(shared_host_command(command), "{command}");
            assert!(!remote_client_command(command), "{command}");
        }
        for command in ["remote_core_authorize", "remote_client_open"] {
            assert!(remote_client_command(command), "{command}");
            assert!(!shared_host_command(command), "{command}");
        }
        for command in [
            "start_terminal",
            "save_editor_file",
            "git_commit",
            "auth_begin_login",
            "push_get_desktop_state",
            "agent_task_send",
        ] {
            assert!(!shared_host_command(command), "{command}");
            assert!(!remote_client_command(command), "{command}");
            assert!(command_allowed(command).is_ok(), "{command}");
        }
    }

    #[test]
    fn one_build_keeps_workspaces_local_and_gates_commands_by_capability() {
        if !cfg!(feature = "remote-host") {
            assert_eq!(workspace_backend(), "local");
        }
        // Sharing local workspaces through the embedded Host needs the Remote pins.
        assert_eq!(
            command_allowed("shared_host_rpc").is_ok(),
            sharing_enabled()
        );
        assert_eq!(
            command_allowed("remote_client_open").is_ok(),
            remote_client_enabled()
        );
    }
}
