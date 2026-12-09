//! Settings → Remote device pairing (pairing.md §5, §7, §10): as the viewer the desktop shows a
//! code made by the Remote core and applies the relay's `pair.created`; as the sharer it redeems
//! a typed code on its embedded Host with the chosen access; it mirrors the Host's
//! `pair.changed` events to the window. Proofs never leave Rust except as the HTTP bodies the
//! spec defines; the webview only gets the code it must display.

use super::{ask, registered_device, trusted, Cmd, RemoteCore};
use crate::auth::AuthController;
use lomi_remote_crypto_canonical::pairing as crypto;
use lomi_remote_crypto_canonical::SignedBundle;
use lomi_remote_protocol::ipc::{LocalCall, LocalError, LocalResult, LocalStreamEvent};
use lomi_remote_protocol::{LocalHostEvent, PairAccess};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Emitter, Manager, State, Webview, Window};
use zeroize::Zeroizing;

#[cfg(unix)]
type HostClient = lomi_platform::unix::LocalClient;
#[cfg(windows)]
type HostClient = lomi_platform::windows::LocalClient;

const MAX_INPUT_BYTES: usize = 512;
const NAME_MAX_CHARS: usize = 40;
const DEFAULT_NAME: &str = "lomi-desktop";
/// The viewer's answer to the relay's `pair.created`: `{outcome: "paired", pairId, partnerName}`,
/// `{outcome: "retry", exchange, display, expiresAt}` (typo, the code stays shown) or
/// `{outcome: "failed", error}` (the pair was taken back).
const PAIR_CREATED_EVENT: &str = "remote-pair-created";

static WATCHING: AtomicBool = AtomicBool::new(false);
/// The pair whose partner keys went to the own Host last, so a repeated event hands them over once.
static TRUSTED_PAIR: Mutex<Option<String>> = Mutex::new(None);

// ---- pure helpers ----

/// A typed code in any §5.1 spelling to the canonical code (§5.2).
fn parse_input(input: &str) -> Option<String> {
    let input = input.trim();
    if input.len() > MAX_INPUT_BYTES {
        return None;
    }
    crypto::parse_code(input).map(|c| c.as_str().to_owned())
}

/// 1-40 characters, no control/format/line-separator characters (Cc, Cf, Zl, Zp), no
/// surrounding whitespace (`DeviceDisplayName`).
fn validate_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    let chars = name.chars().count();
    if chars == 0 || chars > NAME_MAX_CHARS || forbidden_char().is_match(name) {
        return Err("INVALID_NAME".into());
    }
    Ok(name.to_owned())
}

fn forbidden_char() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]").expect("static pattern"))
}

/// `gethostname()` without `.local`, lowercase, at most 40 characters.
fn default_name_from(host: &str) -> String {
    let lower = host.to_lowercase();
    let base = lower.strip_suffix(".local").unwrap_or(&lower);
    let clean: String = base
        .chars()
        .filter(|c| !forbidden_char().is_match(c.encode_utf8(&mut [0; 4])))
        .take(NAME_MAX_CHARS)
        .collect();
    let clean = clean.trim();
    if clean.is_empty() {
        DEFAULT_NAME.into()
    } else {
        clean.to_owned()
    }
}

fn map_local_error(error: &LocalError, conflict: &str) -> String {
    match error {
        LocalError::Conflict => conflict.into(),
        LocalError::InvalidArgument => "INVALID_ARGUMENT".into(),
        LocalError::Cancelled => "CANCELLED".into(),
        LocalError::Unavailable => "HOST_UNAVAILABLE".into(),
        LocalError::PermissionDenied => "HOST_PERMISSION_DENIED".into(),
        LocalError::VersionMismatch => "UPDATE_REQUIRED".into(),
        _ => "HOST_ERROR".into(),
    }
}

/// The `code` of a server `RemoteError` body when it is a plain error code, else `HTTP_<status>`.
fn map_server_error(status: u16, body: &[u8]) -> String {
    serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|v| v["code"].as_str().map(str::to_owned))
        .filter(|c| {
            (1..=48).contains(&c.len())
                && c.bytes()
                    .all(|b| b.is_ascii_uppercase() || b == b'_' || b.is_ascii_digit())
        })
        .unwrap_or_else(|| format!("HTTP_{status}"))
}

/// `(hostId, fingerprint)` from a `PairStatus` value; `None` while the Host reports no identity.
fn own_host(status: &Value) -> Option<(String, String)> {
    let host = &status["host"];
    Some((
        host["hostId"].as_str()?.to_owned(),
        host["fingerprint"].as_str()?.to_owned(),
    ))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn device_fingerprint(info: &super::DeviceInfo) -> Result<[u8; 32], String> {
    let signed: SignedBundle =
        serde_json::from_value(info.bundle.clone()).map_err(|_| "DEVICE_UNAVAILABLE".to_owned())?;
    signed
        .bundle
        .fingerprint()
        .map_err(|_| "DEVICE_UNAVAILABLE".to_owned())
}

/// `pair.redeem`: the sharer's code, chosen access and (on the desktop) its own device.
fn redeem_call(
    code: &str,
    access: &PairAccess,
    name: &str,
    device_id: &str,
    fingerprint: &[u8; 32],
) -> Result<LocalCall, String> {
    serde_json::from_value(json!({
        "method": "pair.redeem",
        "params": {
            "code": code,
            "access": access,
            "name": name,
            "device": { "deviceId": device_id, "fingerprint": hex(fingerprint) },
            "operatorIntent": "confirmed",
        },
    }))
    .map_err(|_| "INVALID_ARGUMENT".to_owned())
}

/// `pair.trust`: the sharer's keys the core verified, for this desktop's own Host.
fn trust_call(done: &Value) -> Result<LocalCall, String> {
    serde_json::from_value(json!({
        "method": "pair.trust",
        "params": {
            "pairId": done["pairId"],
            "partnerDeviceFingerprint": done["partnerDeviceFingerprint"],
            "partnerHostFingerprint": done["hostFingerprint"],
            "operatorIntent": "confirmed",
        },
    }))
    .map_err(|_| "INVALID_ARGUMENT".to_owned())
}

// ---- Host IPC ----

fn host_client(app: &tauri::AppHandle, start: bool) -> Result<HostClient, String> {
    crate::desktop_runtime::require_sharing()?;
    let embedded = app.state::<crate::embedded_host::EmbeddedHost>();
    if !start && !embedded.running() {
        return Err("HOST_UNAVAILABLE".into());
    }
    let profile = embedded.ensure(app).map_err(|_| "HOST_UNAVAILABLE")?;
    HostClient::connect(&profile).map_err(|_| "HOST_UNAVAILABLE".to_owned())
}

fn host_call(
    app: &tauri::AppHandle,
    call: LocalCall,
    start: bool,
    conflict: &str,
) -> Result<LocalResult, String> {
    let mut client = host_client(app, start)?;
    let response = client
        .request(call)
        .map_err(|_| "HOST_UNAVAILABLE".to_owned())?;
    response
        .result
        .map_err(|error| map_local_error(&error, conflict))
}

/// `pair.redeem` outlasts the 10 s request deadline of the Unix local client while the Host
/// waits for the viewer. When the connection gives up, the pair the Host stored in the meantime
/// is reported as still awaiting confirmation (`pair.changed` delivers the end).
fn redeem_on_host(app: &tauri::AppHandle, call: LocalCall) -> Result<Value, String> {
    let mut client = host_client(app, true)?;
    match client.request(call) {
        Ok(response) => response
            .result
            .map_err(|error| map_local_error(&error, "PAIR_EXISTS"))
            .and_then(status_json),
        Err(_) => host_call(app, LocalCall::PairStatus {}, false, "HOST_ERROR")
            .and_then(status_json)
            .ok()
            .filter(|status| !status["pair"].is_null())
            .ok_or_else(|| "HOST_UNAVAILABLE".to_owned()),
    }
}

fn status_json(result: LocalResult) -> Result<Value, String> {
    match result {
        LocalResult::PairStatus(status) => {
            serde_json::to_value(*status).map_err(|_| "HOST_ERROR".to_owned())
        }
        _ => Err("HOST_ERROR".into()),
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "HOST_ERROR".to_owned())?
}

// ---- Host watcher ----

fn on_pair_changed(app: &tauri::AppHandle, status: &Value) {
    let _ = app.emit_to("main", "remote-pair-changed", status);
    trust_pair(app, status);
}

/// Hands the Host-verified partner key of `status` to the Remote core.
fn trust_pair(app: &tauri::AppHandle, status: &Value) {
    let pair = &status["pair"];
    let Some(fp) = pair["partnerHostFingerprint"].as_str() else {
        return;
    };
    let text = |v: &Value| v.as_str().map(str::to_owned);
    let (Some(pair_id), Some(epoch)) = (text(&pair["pairId"]), text(&pair["epoch"])) else {
        return;
    };
    let tx = app
        .state::<RemoteCore>()
        .tx
        .lock()
        .ok()
        .and_then(|s| s.clone());
    if let Some(tx) = tx {
        let _ = tx.send(Cmd::TrustPair {
            pair_id,
            epoch,
            host_fp: Some(fp.to_owned()),
        });
    }
}

fn watch(app: &tauri::AppHandle) -> Result<(), String> {
    // `start = false` checks `running()` right before `ensure`; the watcher must never start the
    // Host. The race (Host stops in between) is accepted: `ensure` would only restart it once.
    let mut client = host_client(app, false)?;
    let first = client
        .request(LocalCall::HostEvents {})
        .map_err(|_| "HOST_UNAVAILABLE".to_owned())?
        .result
        .map_err(|error| map_local_error(&error, "HOST_ERROR"))?;
    on_pair_changed(app, &status_json(first)?);
    loop {
        // Blocks on the Host socket; the timeout only lets the loop notice a dead connection.
        // Other events (`workspace.open`) are handled elsewhere.
        if let Some(LocalStreamEvent::Host(LocalHostEvent::PairChanged(status))) = client
            .next_event(Duration::from_secs(1))
            .map_err(|_| "HOST_UNAVAILABLE")?
        {
            if let Ok(value) = serde_json::to_value(*status) {
                on_pair_changed(app, &value);
            }
        }
    }
}

/// Starts the single watcher thread when the embedded Host is running.
pub(crate) fn start_watch(app: &tauri::AppHandle) {
    if !app.state::<crate::embedded_host::EmbeddedHost>().running()
        || WATCHING.swap(true, Ordering::SeqCst)
    {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                WATCHING.store(false, Ordering::SeqCst);
            }
        }
        let _reset = Reset;
        let _ = watch(&app);
    });
}

// ---- HTTP ----

async fn request(
    auth: &AuthController,
    method: reqwest::Method,
    path: &str,
    body: Vec<u8>,
) -> Result<(u16, Vec<u8>), String> {
    auth.remote_core_request(method, path, body)
        .await
        .map(|(_, status, bytes)| (status, bytes))
        .map_err(|e| e.code)
}

async fn request_ok(
    auth: &AuthController,
    method: reqwest::Method,
    path: &str,
    body: Vec<u8>,
) -> Result<Value, String> {
    match request(auth, method, path, body).await? {
        (200, bytes) => serde_json::from_slice(&bytes).map_err(|_| "INVALID_RESPONSE".to_owned()),
        (status, bytes) => Err(map_server_error(status, &bytes)),
    }
}

// ---- commands ----

/// `{deviceId, pair, host}`; `pair` is the server's `GET /remote/pair` value, `host` the
/// Host's `PairStatus` (only while the embedded Host runs; this never starts it).
#[tauri::command]
pub(crate) async fn remote_pair_state(
    window: Window,
    webview: Webview,
    app: tauri::AppHandle,
    core: State<'_, RemoteCore>,
    auth: State<'_, AuthController>,
) -> Result<Value, String> {
    trusted(&window, &webview)?;
    let tx = core.sender(&app, &auth)?;
    let ids = ask(&tx, Cmd::Ids)
        .await?
        .ok_or("REMOTE_NOT_READY".to_owned())?;
    registered_device(&core, &auth, &ids).await?;
    let pair =
        request_ok(&auth, reqwest::Method::GET, "/remote/pair", Vec::new()).await?["pair"].clone();
    let host = if app.state::<crate::embedded_host::EmbeddedHost>().running() {
        let app = app.clone();
        blocking(move || {
            host_call(&app, LocalCall::PairStatus {}, false, "HOST_ERROR").and_then(status_json)
        })
        .await
        .ok()
    } else {
        None
    };
    if let Some(host) = &host {
        // Self-healing: a watcher that died or a trust the core missed is restored on every read.
        trust_pair(&app, host);
        start_watch(&app);
    }
    Ok(json!({ "deviceId": ids.device, "pair": pair, "host": host }))
}

/// Viewer: shows a new code. `{display, expiresAt}`; the core keeps the code, the server the
/// first CPace message (`POST /remote/pair/codes`). Errors: `PAIR_EXISTS`,
/// `RESOURCE_EXHAUSTED`, `REMOTE_NOT_READY`, else the error text.
#[tauri::command]
pub(crate) async fn remote_pair_code_new(
    window: Window,
    webview: Webview,
    app: tauri::AppHandle,
    core: State<'_, RemoteCore>,
    auth: State<'_, AuthController>,
    name: String,
) -> Result<Value, String> {
    trusted(&window, &webview)?;
    let name = validate_name(&name)?;
    let tx = core.sender(&app, &auth)?;
    let ids = ask(&tx, Cmd::Ids)
        .await?
        .ok_or("REMOTE_NOT_READY".to_owned())?;
    let (info, _seed) = registered_device(&core, &auth, &ids).await?;
    let device_fp = hex(&device_fingerprint(&info)?);
    // The running embedded Host joins the pair as the viewer's Host (reverse access); without
    // one the code names no Host.
    let own = if app.state::<crate::embedded_host::EmbeddedHost>().running() {
        let app = app.clone();
        blocking(move || {
            host_call(&app, LocalCall::PairStatus {}, false, "HOST_ERROR").and_then(status_json)
        })
        .await
        .ok()
        .and_then(|status| own_host(&status))
    } else {
        None
    };
    let (host_id, viewer_host_fp) = own.unzip();
    let offer = ask(&tx, |reply| Cmd::PairCodeNew {
        device_fp,
        viewer_host_fp,
        name,
        host_id,
        reply,
    })
    .await??;
    let body = serde_json::to_vec(&offer["request"]).map_err(|_| "INVALID_ARGUMENT".to_owned())?;
    match request(&auth, reqwest::Method::POST, "/remote/pair/codes", body).await {
        Ok((200, _)) => Ok(json!({ "display": offer["display"], "expiresAt": offer["expiresAt"] })),
        failed => {
            let _ = ask(&tx, Cmd::PairCodeCancel).await;
            Err(match failed {
                Ok((status, answer)) => map_server_error(status, &answer),
                Err(code) => code,
            })
        }
    }
}

/// Viewer: drops the shown code; `{cancelled}` (the server's copy is deleted when there was one).
#[tauri::command]
pub(crate) async fn remote_pair_code_cancel(
    window: Window,
    webview: Webview,
    app: tauri::AppHandle,
    core: State<'_, RemoteCore>,
    auth: State<'_, AuthController>,
) -> Result<Value, String> {
    trusted(&window, &webview)?;
    let tx = core.sender(&app, &auth)?;
    let cancelled = ask(&tx, Cmd::PairCodeCancel).await?;
    if cancelled {
        let _ = request(
            &auth,
            reqwest::Method::DELETE,
            "/remote/pair/codes",
            Vec::new(),
        )
        .await;
    }
    Ok(json!({ "cancelled": cancelled }))
}

/// `None` turns sharing off for the partner.
#[tauri::command]
pub(crate) async fn remote_pair_access_set(
    window: Window,
    webview: Webview,
    app: tauri::AppHandle,
    access: Option<PairAccess>,
) -> Result<Value, String> {
    trusted(&window, &webview)?;
    let call: LocalCall = serde_json::from_value(json!({
        "method": "pair.access.set",
        "params": { "access": access, "operatorIntent": "confirmed" },
    }))
    .map_err(|_| "INVALID_ARGUMENT".to_owned())?;
    blocking(move || host_call(&app, call, false, "PAIR_NOT_TRUSTED").and_then(status_json)).await
}

/// Sharer: redeems the code typed by the owner on this desktop's own Host with the chosen
/// access. The Host waits up to 30 s for the viewer's confirmation; the answer is its
/// `PairStatus` (`awaitingConfirm` while the viewer has not confirmed, `pair.changed` follows).
/// Errors: `INVALID_ARGUMENT` (wrong code), `CANCELLED` (the viewer cancelled the code),
/// `PAIR_EXISTS`, `HOST_UNAVAILABLE`.
#[tauri::command]
pub(crate) async fn remote_pair_redeem(
    window: Window,
    webview: Webview,
    app: tauri::AppHandle,
    core: State<'_, RemoteCore>,
    auth: State<'_, AuthController>,
    input: String,
    access: PairAccess,
    name: String,
) -> Result<Value, String> {
    trusted(&window, &webview)?;
    let code = Zeroizing::new(parse_input(&input).ok_or("PAIR_CODE_INVALID".to_owned())?);
    let name = validate_name(&name)?;
    let tx = core.sender(&app, &auth)?;
    let ids = ask(&tx, Cmd::Ids)
        .await?
        .ok_or("REMOTE_NOT_READY".to_owned())?;
    let (info, _seed) = registered_device(&core, &auth, &ids).await?;
    let call = redeem_call(
        &code,
        &access,
        &name,
        &ids.device,
        &device_fingerprint(&info)?,
    )?;
    let handle = app.clone();
    let status = blocking(move || redeem_on_host(&handle, call)).await?;
    start_watch(&app);
    Ok(status)
}

/// `DELETE /remote/pair`: `{revoked}`.
#[tauri::command]
pub(crate) async fn remote_pair_unpair(
    window: Window,
    webview: Webview,
    auth: State<'_, AuthController>,
) -> Result<Value, String> {
    trusted(&window, &webview)?;
    let answer = request_ok(&auth, reqwest::Method::DELETE, "/remote/pair", Vec::new()).await?;
    Ok(json!({ "revoked": answer["revoked"] == true }))
}

#[tauri::command]
pub(crate) fn remote_device_default_name(
    window: Window,
    webview: Webview,
) -> Result<String, String> {
    trusted(&window, &webview)?;
    Ok(default_name_from(
        lomi_host::suggested_host_display_name(None).as_str(),
    ))
}

#[tauri::command]
pub(crate) async fn remote_device_rename(
    window: Window,
    webview: Webview,
    auth: State<'_, AuthController>,
    name: String,
) -> Result<(), String> {
    trusted(&window, &webview)?;
    let body = serde_json::to_vec(&json!({ "name": validate_name(&name)? }))
        .map_err(|_| "INVALID_ARGUMENT".to_owned())?;
    request_ok(&auth, reqwest::Method::PATCH, "/remote/devices/me", body)
        .await
        .map(|_| ())
}

/// Starts the `pair.changed` watcher (at most one) when the embedded Host is running.
#[tauri::command]
pub(crate) fn remote_pair_watch(
    window: Window,
    webview: Webview,
    app: tauri::AppHandle,
) -> Result<(), String> {
    trusted(&window, &webview)?;
    start_watch(&app);
    Ok(())
}

/// The core applied `pair.created` (viewer) and the outcome names the next relay call.
/// `paired`: confirms with the relay (the sharer's Host then grants access), tells the window and
/// hands the sharer's verified keys to this desktop's own Host. `retry`: a typo, the same code
/// goes on with a fresh exchange. `failed` or an error: the server holds a pair or code this
/// device cannot vouch for, so it is taken back (one retry) before the window hears of it.
pub(crate) fn on_pair_created(
    app: &tauri::AppHandle,
    auth: &AuthController,
    result: Result<Value, String>,
) {
    let (app, auth) = (app.clone(), auth.clone());
    tauri::async_runtime::spawn(async move {
        let sent = match &result {
            Ok(done) => match done["outcome"].as_str() {
                Some("paired") => send_confirm(&auth, done).await,
                Some("retry") => {
                    send(
                        &auth,
                        reqwest::Method::PUT,
                        "/remote/pair/codes",
                        &done["retry"],
                    )
                    .await
                }
                _ => Err("CODE_MISMATCH".to_owned()),
            },
            Err(_) => Err("CODE_MISMATCH".to_owned()),
        };
        let done = result.unwrap_or(Value::Null);
        let event = match sent {
            Ok(()) if done["outcome"] == "paired" => {
                trust_own_host(&app, &done);
                json!({ "outcome": "paired", "pairId": done["pairId"], "partnerName": done["partnerName"] })
            }
            Ok(()) => json!({
                "outcome": "retry",
                "exchange": done["exchange"],
                "display": done["display"],
                "expiresAt": done["expiresAt"],
            }),
            Err(error) => {
                for _ in 0..2 {
                    if let Ok((200 | 404, _)) =
                        request(&auth, reqwest::Method::DELETE, "/remote/pair", Vec::new()).await
                    {
                        break;
                    }
                }
                json!({ "outcome": "failed", "error": error })
            }
        };
        let _ = app.emit_to("main", PAIR_CREATED_EVENT, event);
    });
}

/// One relay call with a JSON body; the server's error code on failure.
async fn send(
    auth: &AuthController,
    method: reqwest::Method,
    path: &str,
    body: &Value,
) -> Result<(), String> {
    let body = serde_json::to_vec(body).map_err(|_| "INVALID_ARGUMENT".to_owned())?;
    request_ok(auth, method, path, body).await.map(|_| ())
}

/// `POST /remote/pair/confirm`, once more when the first try fails.
async fn send_confirm(auth: &AuthController, done: &Value) -> Result<(), String> {
    let result = send(
        auth,
        reqwest::Method::POST,
        "/remote/pair/confirm",
        &done["confirm"],
    )
    .await;
    if result.is_ok() {
        return result;
    }
    send(
        auth,
        reqwest::Method::POST,
        "/remote/pair/confirm",
        &done["confirm"],
    )
    .await
}

/// `pair.trust` on the own Host, once per pair and only while it runs. The Host may not have
/// heard of the pair yet (`CONFLICT`), so it is retried for a few seconds.
fn trust_own_host(app: &tauri::AppHandle, done: &Value) {
    let Some(pair_id) = done["pairId"].as_str() else {
        return;
    };
    let Ok(mut last) = TRUSTED_PAIR.lock() else {
        return;
    };
    if last.as_deref() == Some(pair_id)
        || !app.state::<crate::embedded_host::EmbeddedHost>().running()
    {
        return;
    }
    *last = Some(pair_id.to_owned());
    let (app, done) = (app.clone(), done.clone());
    std::thread::spawn(move || {
        for _ in 0..6 {
            let Ok(call) = trust_call(&done) else {
                return;
            };
            match host_call(&app, call, false, "HOST_NOT_READY") {
                Err(e) if e == "HOST_NOT_READY" => std::thread::sleep(Duration::from_millis(500)),
                _ => return,
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn own_host_needs_both_identity_fields() {
        let host = json!({ "pair": null, "host": { "hostId": "h", "fingerprint": "f" } });
        assert_eq!(own_host(&host), Some(("h".into(), "f".into())));
        assert_eq!(own_host(&json!({ "pair": null, "host": null })), None);
        assert_eq!(own_host(&json!({ "pair": null })), None);
    }

    #[test]
    fn typed_input_accepts_codes_only() {
        for input in ["K7Q4M2XD", " k7q4-m2xd ", "K7Q4 M2XD"] {
            assert_eq!(parse_input(input).as_deref(), Some("K7Q4M2XD"), "{input}");
        }
        // O, I and L are read as 0, 1 and 1.
        assert_eq!(parse_input("OOOO-IIII").as_deref(), Some("00001111"));
        for input in [
            "",
            "K7Q4M2X",
            "K7Q4M2XDD",
            "K7Q4M2XU",
            "https://example.com/K7Q4M2XD",
            "x#K7Q4M2XD",
            &"A".repeat(600),
        ] {
            assert_eq!(parse_input(input), None, "{input}");
        }
    }

    #[test]
    fn names_are_trimmed_and_bounded() {
        assert_eq!(validate_name("  woro-macbook ").unwrap(), "woro-macbook");
        assert_eq!(validate_name(&"a".repeat(40)).unwrap().len(), 40);
        assert_eq!(validate_name(&"ą".repeat(40)).unwrap().chars().count(), 40);
        for bad in [
            "",
            "   ",
            "a\nb",
            "a\u{7}",
            "a\u{202E}b",
            "a\u{200B}b",
            "a\u{2028}b",
            "a\u{2029}b",
            &"a".repeat(41),
        ] {
            assert_eq!(validate_name(bad).unwrap_err(), "INVALID_NAME", "{bad:?}");
        }
    }

    #[test]
    fn the_default_name_is_the_lowercase_host_without_local() {
        assert_eq!(default_name_from("Woro-MacBook.local"), "woro-macbook");
        assert_eq!(default_name_from("box"), "box");
        assert_eq!(default_name_from(""), DEFAULT_NAME);
        assert_eq!(default_name_from(".local"), DEFAULT_NAME);
        assert_eq!(default_name_from(&"A".repeat(60)).len(), 40);
    }

    #[test]
    fn errors_map_to_the_codes_the_ui_knows() {
        assert_eq!(
            map_local_error(&LocalError::Conflict, "PAIR_EXISTS"),
            "PAIR_EXISTS"
        );
        assert_eq!(
            map_local_error(&LocalError::Conflict, "PAIR_NOT_TRUSTED"),
            "PAIR_NOT_TRUSTED"
        );
        assert_eq!(
            map_local_error(&LocalError::Unavailable, "X"),
            "HOST_UNAVAILABLE"
        );
        assert_eq!(
            map_local_error(&LocalError::InvalidArgument, "X"),
            "INVALID_ARGUMENT"
        );
        assert_eq!(
            map_local_error(&LocalError::NativeBindRejected, "X"),
            "HOST_ERROR"
        );
        let body = br#"{"code":"PAIR_CODE_INVALID","message":"m","retryable":false}"#;
        assert_eq!(map_server_error(404, body), "PAIR_CODE_INVALID");
        assert_eq!(
            map_server_error(429, br#"{"code":"RESOURCE_EXHAUSTED"}"#),
            "RESOURCE_EXHAUSTED"
        );
        assert_eq!(map_server_error(502, b"<html>"), "HTTP_502");
        assert_eq!(
            map_server_error(400, br#"{"code":"not a code"}"#),
            "HTTP_400"
        );
    }

    #[test]
    fn the_redeem_and_trust_calls_match_the_ipc_wire() {
        let access = PairAccess::preset(lomi_remote_protocol::AccessPreset::Work).unwrap();
        let call = redeem_call(
            "K7Q4M2XD",
            &access,
            "woro-macbook",
            "0d1e2f3a-4b5c-4d6e-8f7a-8b9c0d1e2f3a",
            &[7; 32],
        )
        .unwrap();
        assert!(matches!(call, LocalCall::PairRedeem(_)));
        assert!(redeem_call("K7Q4M2XD", &access, "x", "not-a-uuid", &[7; 32]).is_err());
        assert!(redeem_call(
            "short",
            &access,
            "x",
            "0d1e2f3a-4b5c-4d6e-8f7a-8b9c0d1e2f3a",
            &[7; 32]
        )
        .is_err());

        let done = json!({
            "pairId": "5b0e6c1a-8f2d-4c3b-9a7e-1d2c3b4a5f60",
            "partnerDeviceFingerprint": "0".repeat(64),
            "hostFingerprint": "a".repeat(64),
        });
        assert!(matches!(
            trust_call(&done).unwrap(),
            LocalCall::PairTrust(_)
        ));
        assert!(trust_call(&json!({ "pairId": "x" })).is_err());
    }
}
