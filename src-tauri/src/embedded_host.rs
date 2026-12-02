//! The Lomi Host running inside this app to share live workspaces remotely. It is the same
//! Host as the CLI's, serving this app's own terminals and chat engine over a private profile,
//! and is reached through the same local IPC as an installed Host.
use crate::{ai_chat::AiChat, terminal::Terminals};
use std::{path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};

#[derive(Default)]
pub(crate) struct EmbeddedHost(Mutex<Option<lomi_host::EmbeddedHost>>);

impl EmbeddedHost {
    /// Starts the Host on first use (or after it failed) and returns its profile.
    pub(crate) fn ensure(&self, app: &AppHandle) -> Result<PathBuf, String> {
        let profile = profile(app)?;
        let mut slot = self
            .0
            .lock()
            .map_err(|_| "The local Host is unavailable.")?;
        if slot.as_ref().is_some_and(|host| !host.is_finished()) {
            return Ok(profile);
        }
        if let Some(failed) = slot.take() {
            let _ = failed.shutdown();
        }
        let chat = app.state::<AiChat>().engine(app)?.clone();
        let host = lomi_host::start_embedded(lomi_host::EmbeddedConfig {
            profile: profile.clone(),
            terminals: app.state::<Terminals>().service(),
            chat,
        })
        .map_err(|error| format!("The local Host did not start ({error:?})."))?;
        *slot = Some(host);
        Ok(profile)
    }

    /// Lets the next `terminal.create` with `operation` record a running terminal of this app.
    pub(crate) fn adopt(
        &self,
        operation: lomi_remote_protocol::OperationId,
        session: lomi_remote_protocol::TerminalSessionId,
        epoch: lomi_remote_protocol::SessionEpoch,
    ) -> Result<(), String> {
        let slot = self
            .0
            .lock()
            .map_err(|_| "The local Host is unavailable.")?;
        slot.as_ref()
            .ok_or("The local Host is not running.")?
            .adopt(operation, session, epoch);
        Ok(())
    }
}

/// `<app data>/host`, private to this account like any Host profile.
fn profile(app: &AppHandle) -> Result<PathBuf, String> {
    let profile = app
        .path()
        .app_data_dir()
        .map_err(|_| "App data is unavailable.")?
        .join("host");
    if !profile.exists() {
        std::fs::create_dir_all(&profile).map_err(|error| error.to_string())?;
        #[cfg(unix)]
        std::fs::set_permissions(
            &profile,
            std::os::unix::fs::PermissionsExt::from_mode(0o700),
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(profile)
}
