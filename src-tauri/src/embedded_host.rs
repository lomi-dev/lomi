//! The Lomi Host running inside this app to share live workspaces remotely. It is the same
//! Host as the CLI's, serving this app's own terminals and chat engine over a private profile,
//! and is reached through the same local IPC as an installed Host.
use crate::{ai_chat::AiChat, terminal::Terminals};
use std::{path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};

#[derive(Default)]
pub(crate) struct EmbeddedHost(Mutex<Option<(lomi_host::EmbeddedHost, KeepAwake)>>);

impl EmbeddedHost {
    /// Whether the Host serves; a Host that ended on its own is released (and its sleep
    /// prevention with it).
    pub(crate) fn running(&self) -> bool {
        let Ok(mut slot) = self.0.lock() else {
            return false;
        };
        if slot.as_ref().is_some_and(|(host, _)| host.is_finished()) {
            if let Some((host, _awake)) = slot.take() {
                let _ = host.shutdown();
            }
        }
        slot.is_some()
    }

    /// Stops serving remotely; this app's terminals and chats keep running. Holds the slot
    /// until the profile is released, so a following start cannot race the old Host.
    pub(crate) fn stop(&self) {
        if let Ok(mut slot) = self.0.lock() {
            if let Some((host, _awake)) = slot.take() {
                let _ = host.shutdown();
            }
        }
    }

    /// Starts the Host on first use (or after it failed) and returns its profile.
    pub(crate) fn ensure(&self, app: &AppHandle) -> Result<PathBuf, String> {
        let profile = profile(app)?;
        let mut slot = self
            .0
            .lock()
            .map_err(|_| "The local Host is unavailable.")?;
        if slot.as_ref().is_some_and(|(host, _)| !host.is_finished()) {
            return Ok(profile);
        }
        if let Some((failed, _)) = slot.take() {
            let _ = failed.shutdown();
        }
        let chat = app.state::<AiChat>().engine(app)?.clone();
        let host = lomi_host::start_embedded(lomi_host::EmbeddedConfig {
            profile: profile.clone(),
            terminals: app.state::<Terminals>().service(),
            chat,
        })
        .map_err(|error| format!("The local Host did not start ({error:?})."))?;
        *slot = Some((host, KeepAwake::start()));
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
            .0
            .adopt(operation, session, epoch);
        Ok(())
    }
}

/// This app's own Host id, read from its profile without starting it, so the Remote list can
/// leave out the workspaces this app itself shares (they are already local here).
#[tauri::command]
pub(crate) fn embedded_host_id(app: AppHandle) -> Option<String> {
    let path = app.path().app_data_dir().ok()?.join("host/host-init.json");
    let receipt: serde_json::Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    receipt["hostId"].as_str().map(str::to_owned)
}

/// `<app data>/host`, private to this account like any Host profile.
fn profile(app: &AppHandle) -> Result<PathBuf, String> {
    let profile = app
        .path()
        .app_data_dir()
        .map_err(|_| "App data is unavailable.")?
        .join("host");
    #[cfg(unix)]
    if !profile.exists() {
        std::fs::create_dir_all(&profile).map_err(|error| error.to_string())?;
        std::fs::set_permissions(
            &profile,
            std::os::unix::fs::PermissionsExt::from_mode(0o700),
        )
        .map_err(|error| error.to_string())?;
    }
    // Windows: the Host creates the directory itself with an owner-only, protected DACL; one
    // made here would inherit the parent's ACL and be refused. An empty one left by an older
    // build is removed so the Host can create it.
    #[cfg(windows)]
    {
        let parent = profile.parent().ok_or("App data is unavailable.")?;
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        if std::fs::read_dir(&profile).is_ok_and(|mut entries| entries.next().is_none()) {
            let _ = std::fs::remove_dir(&profile);
        }
    }
    Ok(profile)
}

/// Keeps the computer from idle sleep while something is shared, so remote devices stay
/// connected. Best effort; ends with the Host or this app.
pub(crate) struct KeepAwake {
    #[cfg(unix)]
    child: Option<std::process::Child>,
    #[cfg(windows)]
    _stop: Option<std::sync::mpsc::Sender<()>>,
}

impl KeepAwake {
    #[cfg(target_os = "macos")]
    fn start() -> Self {
        // `-w`: caffeinate also ends if this app dies.
        let child = std::process::Command::new("/usr/bin/caffeinate")
            .args(["-i", "-w", &std::process::id().to_string()])
            .stdin(std::process::Stdio::null())
            .spawn()
            .ok();
        Self { child }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    fn start() -> Self {
        // The inhibitor lasts while `cat` reads our pipe, which closes when we stop or die.
        let child = std::process::Command::new("systemd-inhibit")
            .args([
                "--what=idle:sleep",
                "--who=Lomi",
                "--why=Sharing a workspace remotely",
                "--mode=block",
                "cat",
            ])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .ok();
        Self { child }
    }

    #[cfg(windows)]
    fn start() -> Self {
        use windows_sys::Win32::System::Power::{
            SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
        };
        // The request belongs to the thread that made it, so a thread holds it until stopped.
        let (stop, stopped) = std::sync::mpsc::channel::<()>();
        let spawned = std::thread::Builder::new()
            .name("lomi-keep-awake".into())
            .spawn(move || unsafe {
                SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
                let _ = stopped.recv();
                SetThreadExecutionState(ES_CONTINUOUS);
            });
        Self {
            _stop: spawned.ok().map(|_| stop),
        }
    }
}

#[cfg(unix)]
impl Drop for KeepAwake {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            drop(child.stdin.take());
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
