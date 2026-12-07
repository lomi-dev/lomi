//! The Lomi Host running inside this app to share live workspaces remotely. It is the same
//! Host as the CLI's, serving this app's own terminals and chat engine over a private profile,
//! and is reached through the same local IPC as an installed Host.
//!
//! Lifecycle (R7, `pairing.md` §10): it runs while this desktop shares to its partner (or a
//! Settings → Remote pairing action started it). While it runs, one connection follows its
//! `host.events` and forwards them to the UI: [`PAIR_EVENT`] with the `PairStatus` (`null` once
//! the Host stops) and [`OPEN_EVENT`] when the partner reopens a recent workspace.
use crate::{ai_chat::AiChat, terminal::Terminals};
use lomi_remote_protocol::{
    ipc::{LocalCall, LocalResult, LocalStreamEvent},
    LocalHostEvent, PairStatus,
};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(unix)]
type HostClient = lomi_platform::unix::LocalClient;
#[cfg(windows)]
type HostClient = lomi_platform::windows::LocalClient;

/// `PairStatus | null`: the embedded Host's pair as it last reported it.
pub(crate) const PAIR_EVENT: &str = "embedded-host-pair";
/// `LocalWorkspaceOpenRequest`: the partner asked to open one of this Host's recent workspaces.
pub(crate) const OPEN_EVENT: &str = "embedded-host-open";

#[derive(Default)]
pub(crate) struct EmbeddedHost {
    slot: Mutex<Option<(lomi_host::EmbeddedHost, KeepAwake)>>,
    /// Bumped at every start, so a finished event follower of an older Host stays quiet.
    generation: AtomicU64,
    status: Mutex<Option<PairStatus>>,
}

impl EmbeddedHost {
    /// Whether the Host serves; a Host that ended on its own is released (and its sleep
    /// prevention with it).
    pub(crate) fn running(&self) -> bool {
        let Ok(mut slot) = self.slot.lock() else {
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
    pub(crate) fn stop(&self, app: &AppHandle) {
        if let Ok(mut slot) = self.slot.lock() {
            self.generation.fetch_add(1, Ordering::SeqCst);
            if let Some((host, _awake)) = slot.take() {
                let _ = host.shutdown();
            }
            // Stopped on purpose (signed out or no access): the next launch keeps it stopped.
            if let Ok(path) = marker_path(app) {
                let _ = crate::storage_guard::atomic(&path, marker(false));
            }
            self.report(app, None, None);
        }
    }

    /// Gives the next account a new Host: a Host identity is pinned to one account forever.
    /// Stops the Host and retires its profile and resume marker; the next `ensure` makes a
    /// new identity. shortcut: the old profile's key-encryption key stays in the OS keychain
    /// (no lomi_host API deletes it), remove it there if the orphan matters.
    pub(crate) fn reset(&self, app: &AppHandle) -> Result<(), String> {
        self.stop(app);
        let data = app
            .path()
            .app_data_dir()
            .map_err(|_| "App data is unavailable.")?;
        let dir = data.join("host");
        match std::fs::symlink_metadata(&dir) {
            Ok(meta) if meta.is_dir() => std::fs::remove_dir_all(&dir),
            Ok(_) => return Err("The Host profile is not a directory.".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
        .map_err(|error| error.to_string())?;
        match std::fs::remove_file(marker_path(app)?) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
            _ => Ok(()),
        }
    }

    /// Starts the Host on first use (or after it failed) and returns its profile.
    pub(crate) fn ensure(&self, app: &AppHandle) -> Result<PathBuf, String> {
        let profile = profile(app)?;
        let mut slot = self
            .slot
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
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        follow_events(app.clone(), profile.clone(), generation);
        Ok(profile)
    }

    /// The pair the running Host last reported; `None` while it is stopped. A report of the
    /// Host started as `generation` is dropped once another one started or it was stopped.
    fn report(&self, app: &AppHandle, generation: Option<u64>, status: Option<PairStatus>) {
        let Ok(mut last) = self.status.lock() else {
            return;
        };
        if generation.is_some_and(|g| g != self.generation.load(Ordering::SeqCst)) {
            return;
        }
        if let Some(status) = &status {
            // Read at the next launch: start the Host only if it shared last time.
            if let Ok(path) = marker_path(app) {
                let _ = crate::storage_guard::atomic(&path, marker(shares(status)));
            }
        }
        last.clone_from(&status);
        let _ = app.emit(PAIR_EVENT, status);
    }

    /// Lets the next `terminal.create` with `operation` record a running terminal of this app.
    pub(crate) fn adopt(
        &self,
        operation: lomi_remote_protocol::OperationId,
        session: lomi_remote_protocol::TerminalSessionId,
        epoch: lomi_remote_protocol::SessionEpoch,
    ) -> Result<(), String> {
        let slot = self
            .slot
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

/// Follows `host.events` of the Host started as `generation` until it stops. A broken
/// subscription is renewed while that Host runs: `host.events` answers `UNAVAILABLE` until the
/// Host's sign-in is ready, which can take minutes on a first start (device approval).
fn follow_events(app: AppHandle, profile: PathBuf, generation: u64) {
    let spawned = std::thread::Builder::new()
        .name("lomi-host-events".into())
        .spawn(move || {
            let host = app.state::<EmbeddedHost>();
            let current = || host.generation.load(Ordering::SeqCst) == generation;
            // The Remote core trusts the partner Host only through this watcher; start it here so a
            // Host resumed at sign-in is trusted without opening Settings -> Remote.
            crate::remote_core::pairing::start_watch(&app);
            let mut failures = 0u32;
            while current() {
                if let Ok(mut client) = HostClient::connect(&profile) {
                    if let Ok(Ok(LocalResult::PairStatus(status))) =
                        client.request(LocalCall::HostEvents {}).map(|r| r.result)
                    {
                        failures = 0;
                        host.report(&app, Some(generation), Some(*status));
                        // A timeout only means no event yet; an error ends this subscription.
                        while let Ok(event) = client.next_event(std::time::Duration::from_secs(60))
                        {
                            match event {
                                Some(LocalStreamEvent::Host(LocalHostEvent::PairChanged(
                                    status,
                                ))) => host.report(&app, Some(generation), Some(*status)),
                                Some(LocalStreamEvent::Host(LocalHostEvent::WorkspaceOpen(
                                    request,
                                ))) if current() => {
                                    let _ = app.emit(OPEN_EVENT, request);
                                }
                                _ => {}
                            }
                        }
                    }
                }
                if !host.running() {
                    break;
                }
                failures = (failures + 1).min(5);
                std::thread::sleep(std::time::Duration::from_secs(failures.into()));
            }
            // Reached once this Host stopped or another replaced it (`report` drops a replaced one).
            if !host.running() {
                host.report(&app, Some(generation), None);
            }
        });
    if let Err(error) = spawned {
        eprintln!("The Host event follower did not start: {error}");
    }
}

/// This desktop shares its workspaces to the partner (R7).
fn shares(status: &PairStatus) -> bool {
    status
        .pair
        .as_ref()
        .is_some_and(|pair| pair.outgoing.is_some())
}

fn marker(shares: bool) -> &'static [u8] {
    if shares {
        b"true"
    } else {
        b"false"
    }
}

/// A missing or unreadable marker keeps the Host stopped.
fn resumes(marker: &[u8]) -> bool {
    marker == b"true"
}

fn marker_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| "App data is unavailable.")?
        .join("host-pair-sharing.json"))
}

/// At sign-in: starts the Host only if it shared to the partner when it last ran (R7). It then
/// reconciles the pair with the server and reports it through [`PAIR_EVENT`]. Returns whether
/// this call started it.
#[tauri::command]
pub(crate) async fn embedded_host_resume(
    window: tauri::Window,
    webview: tauri::Webview,
    app: AppHandle,
) -> Result<bool, String> {
    crate::shared_host::trusted_full_window(&window, &webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        let host = app.state::<EmbeddedHost>();
        if !host.running() {
            let shared = marker_path(&app)
                .ok()
                .and_then(|path| std::fs::read(path).ok());
            if !shared.as_deref().is_some_and(resumes) {
                return Ok(false);
            }
            crate::desktop_runtime::require_sharing()?;
            host.ensure(&app)?;
            return Ok(true);
        }
        Ok(false)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// This computer's name as the workspace list shows it under local workspaces (R8):
/// the host name without `.local`, lower case.
#[tauri::command]
pub(crate) fn local_device_name(
    window: tauri::Window,
    webview: tauri::Webview,
) -> Result<Option<String>, String> {
    crate::shared_host::trusted_full_window(&window, &webview)?;
    Ok(native_host_name().as_deref().and_then(device_name))
}

fn device_name(raw: &str) -> Option<String> {
    let name = raw.trim();
    let name = name.strip_suffix(".local").unwrap_or(name).to_lowercase();
    (!name.is_empty()).then_some(name)
}

#[cfg(unix)]
fn native_host_name() -> Option<String> {
    let mut bytes = [0u8; 256];
    // One byte stays free so the name is terminated even at the buffer limit.
    let result =
        unsafe { libc::gethostname(bytes.as_mut_ptr().cast(), bytes.len().saturating_sub(1)) };
    if result != 0 {
        return None;
    }
    let length = bytes.iter().position(|byte| *byte == 0)?;
    String::from_utf8(bytes[..length].to_vec()).ok()
}

#[cfg(windows)]
fn native_host_name() -> Option<String> {
    std::env::var("COMPUTERNAME").ok()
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

#[cfg(test)]
mod tests {
    use super::{device_name, marker, resumes, shares};
    use lomi_remote_protocol::PairStatus;

    fn status(outgoing: Option<&str>) -> PairStatus {
        let access = outgoing.map_or(serde_json::Value::Null, |_| {
            serde_json::json!({"preset": "view", "capabilities": ["workspace.read", "terminal.observe", "files.read", "git.read", "chat.read"]})
        });
        serde_json::from_value(serde_json::json!({
            "pair": {
                "pairId": "5b0e6c1a-8f2d-4c3b-9a7e-1d2c3b4a5f60", "epoch": "2",
                "me": {"slot": 1, "kind": "desktop", "name": "woro-macbook", "lastSeenAt": null},
                "partner": {"slot": 2, "kind": "desktop", "name": "woro-linux", "lastSeenAt": null},
                "outgoing": access, "incoming": null,
                "partnerDeviceFingerprint": null, "partnerHostFingerprint": null, "check": null,
                "awaitingConfirm": false
            },
            "code": null
        }))
        .unwrap()
    }

    #[test]
    fn the_host_resumes_only_after_it_shared_to_the_partner() {
        let unpaired = PairStatus {
            pair: None,
            code: None,
        };
        for (status, resumed) in [
            (status(Some("view")), true),
            (status(None), false),
            (unpaired, false),
        ] {
            assert_eq!(resumes(marker(shares(&status))), resumed);
        }
        // No marker yet, or one written by something else: the Host stays stopped.
        assert!(!resumes(b""));
        assert!(!resumes(b"TRUE"));
    }

    #[test]
    fn device_names_drop_local_and_case() {
        assert_eq!(
            device_name("Woro-MacBook.local").as_deref(),
            Some("woro-macbook")
        );
        assert_eq!(device_name(" woro-linux\n").as_deref(), Some("woro-linux"));
        assert_eq!(device_name("WORO-SERVER").as_deref(), Some("woro-server"));
        assert_eq!(device_name("  "), None);
    }
}

/// Whether the Host was approved for another account than `account`.
pub(crate) fn owner_differs(owner: Option<&str>, account: &str) -> bool {
    owner.is_some_and(|owner| owner != account)
}

#[cfg(test)]
mod reset_tests {
    use super::owner_differs;

    #[test]
    fn only_another_known_owner_resets() {
        assert!(!owner_differs(None, "a"));
        assert!(!owner_differs(Some("a"), "a"));
        assert!(owner_differs(Some("a"), "b"));
    }
}
