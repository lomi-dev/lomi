//! Device approval over the local IPC of the Remote Host (plan-1.0 P3c.4): list devices and
//! waiting approvals, approve by the code the DEVICE shows, deny, revoke and the auto/confirm
//! mode, plus an OS-inbox notice when a device connects or asks for control. The Host never
//! shows a code of its own; the owner reads it off the device and types it here.
//!
//! The functions work over [`HostCalls`], so the logic is tested against a mock; the real
//! implementation is the shared Host client.

use lomi_remote_protocol::ipc::{
    LocalCall, LocalDeviceApprove, LocalDeviceMode, LocalDeviceModeState, LocalDeviceNoticeKind,
    LocalDeviceRevoke, LocalDeviceTarget, LocalDeviceText, LocalDevices, LocalError, LocalResult,
};
use tauri::{Manager, State, Webview, Window};

pub(crate) trait HostCalls {
    fn call(&self, call: LocalCall) -> Result<Result<LocalResult, LocalError>, String>;
}

/// Codes the UI shows for a refused call; the Host's own error names stay out of the UI.
fn refusal(error: LocalError) -> String {
    match error {
        // A wrong code, or nothing waits any more.
        LocalError::Conflict => "NOTHING_WAITING",
        LocalError::PermissionDenied => "LOCKED",
        LocalError::InvalidArgument => "INVALID",
        _ => "UNAVAILABLE",
    }
    .to_owned()
}

fn devices(h: &impl HostCalls, call: LocalCall) -> Result<LocalDevices, String> {
    match h.call(call)?.map_err(refusal)? {
        LocalResult::Devices(d) => Ok(d),
        _ => Err("UNAVAILABLE".into()),
    }
}

fn text(value: String) -> Result<LocalDeviceText, String> {
    LocalDeviceText::try_from(value).map_err(|_| "INVALID".to_owned())
}

fn hex(value: &str, len: usize) -> bool {
    value.len() == len && value.bytes().all(|b| b.is_ascii_hexdigit())
}

pub(crate) fn list(h: &impl HostCalls) -> Result<LocalDevices, String> {
    devices(h, LocalCall::DevicesList {})
}

pub(crate) fn approve(h: &impl HostCalls, code: String) -> Result<LocalDevices, String> {
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return Err("INVALID".into());
    }
    let code = text(code)?;
    devices(h, LocalCall::DevicesApprove(LocalDeviceApprove { code }))
}

pub(crate) fn deny(h: &impl HostCalls, circuit: String) -> Result<LocalDevices, String> {
    if !hex(&circuit, 32) {
        return Err("INVALID".into());
    }
    let circuit = text(circuit)?;
    devices(h, LocalCall::DevicesDeny(LocalDeviceTarget { circuit }))
}

pub(crate) fn revoke(h: &impl HostCalls, fingerprint: String) -> Result<LocalDevices, String> {
    if !hex(&fingerprint, 64) {
        return Err("INVALID".into());
    }
    let fingerprint = text(fingerprint)?;
    devices(
        h,
        LocalCall::DevicesRevoke(LocalDeviceRevoke { fingerprint }),
    )
}

pub(crate) fn set_mode(h: &impl HostCalls, mode: &str) -> Result<LocalDevices, String> {
    let mode = match mode {
        "auto" => LocalDeviceMode::Auto,
        "confirm" => LocalDeviceMode::Confirm,
        _ => return Err("INVALID".into()),
    };
    match h
        .call(LocalCall::DevicesModeSet(LocalDeviceModeState { mode }))?
        .map_err(refusal)?
    {
        LocalResult::DeviceMode(_) => list(h),
        _ => Err("UNAVAILABLE".into()),
    }
}

/// Title and body of the inbox entries the Host's notices turn into.
pub(crate) fn notices(h: &impl HostCalls) -> Result<Vec<(String, String)>, String> {
    let LocalResult::DeviceNotices(list) =
        h.call(LocalCall::DevicesNotices {})?.map_err(refusal)?
    else {
        return Err("UNAVAILABLE".into());
    };
    Ok(list
        .0
        .iter()
        .map(|n| {
            let name = n.device_name.as_str();
            match n.kind {
                LocalDeviceNoticeKind::NewDevice => {
                    ("New device connected".into(), name.to_owned())
                }
                LocalDeviceNoticeKind::ControlRequested => (
                    "A device asks for control".into(),
                    format!("{name}: type the code it shows in Settings, Remote devices."),
                ),
                LocalDeviceNoticeKind::GrantsFull => (
                    "Device limit reached".into(),
                    format!("{name} could not be added. Revoke a device first."),
                ),
                LocalDeviceNoticeKind::RateLimited => (
                    "Too many control requests".into(),
                    format!("{name} was refused for a while."),
                ),
            }
        })
        .collect())
}

struct Shared<'a>(&'a crate::shared_host::SharedHost, &'static str);

impl HostCalls for Shared<'_> {
    fn call(&self, call: LocalCall) -> Result<Result<LocalResult, LocalError>, String> {
        self.0.device_request(self.1, call)
    }
}

async fn run<T: Send + 'static>(
    state: State<'_, crate::shared_host::SharedHost>,
    f: impl FnOnce(&Shared) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let host = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || f(&Shared(&host, "main")))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn host_devices_list(
    window: Window,
    webview: Webview,
    state: State<'_, crate::shared_host::SharedHost>,
) -> Result<LocalDevices, String> {
    crate::shared_host::trusted_full_window(&window, &webview)?;
    run(state, |h| list(h)).await
}

#[tauri::command]
pub(crate) async fn host_devices_approve(
    window: Window,
    webview: Webview,
    state: State<'_, crate::shared_host::SharedHost>,
    code: String,
) -> Result<LocalDevices, String> {
    crate::shared_host::trusted_full_window(&window, &webview)?;
    run(state, move |h| approve(h, code)).await
}

#[tauri::command]
pub(crate) async fn host_devices_deny(
    window: Window,
    webview: Webview,
    state: State<'_, crate::shared_host::SharedHost>,
    circuit: String,
) -> Result<LocalDevices, String> {
    crate::shared_host::trusted_full_window(&window, &webview)?;
    run(state, move |h| deny(h, circuit)).await
}

#[tauri::command]
pub(crate) async fn host_devices_revoke(
    window: Window,
    webview: Webview,
    state: State<'_, crate::shared_host::SharedHost>,
    fingerprint: String,
) -> Result<LocalDevices, String> {
    crate::shared_host::trusted_full_window(&window, &webview)?;
    run(state, move |h| revoke(h, fingerprint)).await
}

#[tauri::command]
pub(crate) async fn host_devices_set_mode(
    window: Window,
    webview: Webview,
    state: State<'_, crate::shared_host::SharedHost>,
    mode: String,
) -> Result<LocalDevices, String> {
    crate::shared_host::trusted_full_window(&window, &webview)?;
    run(state, move |h| set_mode(h, &mode)).await
}

const NOTICE_POLL: std::time::Duration = std::time::Duration::from_secs(4);

/// Moves the Host's device notices into the notification inbox. Polls only while some view
/// already talks to the Host, so it never starts one.
pub(crate) fn start_notices(app: tauri::AppHandle) {
    // Also for the embedded sharing Host; polling only runs while a Host connection exists.
    if !crate::desktop_runtime::sharing_enabled() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(NOTICE_POLL).await;
            let host = app
                .state::<crate::shared_host::SharedHost>()
                .inner()
                .clone();
            if !host.has_client() {
                continue;
            }
            let got = tauri::async_runtime::spawn_blocking(move || {
                notices(&Shared(&host, "device-notices"))
            })
            .await;
            for (title, body) in got.into_iter().flatten().flatten() {
                let _ = crate::notifications::record(
                    &app,
                    crate::notifications::NotificationKind::Attention,
                    None,
                    None,
                    &title,
                    &body,
                );
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use lomi_remote_protocol::ipc::LocalDeviceNotice;
    use lomi_remote_protocol::rpc::BoundedList;
    use std::sync::Mutex;

    struct Mock {
        calls: Mutex<Vec<LocalCall>>,
        answer: Mutex<Vec<Result<LocalResult, LocalError>>>,
    }

    impl Mock {
        fn new(answers: Vec<Result<LocalResult, LocalError>>) -> Self {
            Self {
                calls: Mutex::default(),
                answer: Mutex::new(answers),
            }
        }
    }

    impl HostCalls for Mock {
        fn call(&self, call: LocalCall) -> Result<Result<LocalResult, LocalError>, String> {
            self.calls.lock().unwrap().push(call);
            Ok(self.answer.lock().unwrap().remove(0))
        }
    }

    fn empty(mode: LocalDeviceMode) -> LocalDevices {
        LocalDevices {
            mode,
            host_fingerprint: None,
            grants: BoundedList(vec![]),
            pending: BoundedList(vec![]),
        }
    }

    #[test]
    fn approve_sends_only_a_six_digit_code_and_maps_refusals() {
        let mock = Mock::new(vec![
            Ok(LocalResult::Devices(empty(LocalDeviceMode::Auto))),
            Err(LocalError::Conflict),
            Err(LocalError::PermissionDenied),
        ]);
        for bad in ["12345", "1234567", "12345a", ""] {
            assert_eq!(approve(&mock, bad.into()).unwrap_err(), "INVALID");
        }
        assert!(
            mock.calls.lock().unwrap().is_empty(),
            "nothing reached the Host"
        );
        assert!(approve(&mock, "123456".into()).is_ok());
        assert_eq!(
            approve(&mock, "000000".into()).unwrap_err(),
            "NOTHING_WAITING"
        );
        assert_eq!(approve(&mock, "000000".into()).unwrap_err(), "LOCKED");
        let calls = mock.calls.lock().unwrap();
        assert!(matches!(&calls[0], LocalCall::DevicesApprove(a) if a.code.as_str() == "123456"));
    }

    #[test]
    fn deny_and_revoke_validate_their_hex_arguments() {
        let ok = || Ok(LocalResult::Devices(empty(LocalDeviceMode::Confirm)));
        let mock = Mock::new(vec![ok(), ok()]);
        assert_eq!(deny(&mock, "zz".into()).unwrap_err(), "INVALID");
        assert_eq!(revoke(&mock, "ab".repeat(16)).unwrap_err(), "INVALID");
        assert!(deny(&mock, "ab".repeat(16)).is_ok());
        assert!(revoke(&mock, "cd".repeat(32)).is_ok());
        let calls = mock.calls.lock().unwrap();
        assert!(
            matches!(&calls[0], LocalCall::DevicesDeny(t) if t.circuit.as_str() == "ab".repeat(16))
        );
        assert!(
            matches!(&calls[1], LocalCall::DevicesRevoke(t) if t.fingerprint.as_str() == "cd".repeat(32))
        );
    }

    #[test]
    fn mode_is_set_then_the_list_is_read_back() {
        let mock = Mock::new(vec![
            Ok(LocalResult::DeviceMode(LocalDeviceModeState {
                mode: LocalDeviceMode::Confirm,
            })),
            Ok(LocalResult::Devices(empty(LocalDeviceMode::Confirm))),
        ]);
        assert_eq!(set_mode(&mock, "other").unwrap_err(), "INVALID");
        let d = set_mode(&mock, "confirm").unwrap();
        assert_eq!(d.mode, LocalDeviceMode::Confirm);
        let calls = mock.calls.lock().unwrap();
        assert!(
            matches!(&calls[0], LocalCall::DevicesModeSet(m) if m.mode == LocalDeviceMode::Confirm)
        );
        assert!(matches!(&calls[1], LocalCall::DevicesList {}));
    }

    #[test]
    fn notices_become_inbox_text_and_a_wrong_result_type_is_an_error() {
        let notice = |kind, name: &str| LocalDeviceNotice {
            kind,
            device_name: LocalDeviceText::try_from(name.to_owned()).unwrap(),
        };
        let mock = Mock::new(vec![
            Ok(LocalResult::DeviceNotices(BoundedList(vec![
                notice(LocalDeviceNoticeKind::NewDevice, "Phone"),
                notice(LocalDeviceNoticeKind::ControlRequested, "Laptop"),
            ]))),
            Ok(LocalResult::Devices(empty(LocalDeviceMode::Auto))),
        ]);
        let got = notices(&mock).unwrap();
        assert_eq!(got[0], ("New device connected".into(), "Phone".into()));
        assert!(got[1].0.contains("control") && got[1].1.starts_with("Laptop"));
        assert_eq!(notices(&mock).unwrap_err(), "UNAVAILABLE");
    }
}
