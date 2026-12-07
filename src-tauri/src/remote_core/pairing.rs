//! Settings → Remote device pairing (pairing.md §5, §7, §10): the desktop creates a code on its
//! embedded Host, redeems a code as a viewing device, and mirrors the Host's `pair.changed`
//! events to the window. Codes and proofs never leave this module except as the HTTP bodies
//! the spec defines; the webview only ever gets the canonical code it must display.

use super::{ask, registered_device, trusted, Cmd, CoreIdentity, RemoteCore};
use crate::auth::AuthController;
use lomi_remote_crypto_canonical::pairing::{self as crypto, PairKey};
use lomi_remote_crypto_canonical::SignedBundle;
use lomi_remote_protocol::ipc::{LocalCall, LocalError, LocalResult, LocalStreamEvent};
use lomi_remote_protocol::{LocalHostEvent, PairAccess};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, State, Webview, Window};
use zeroize::Zeroizing;

#[cfg(unix)]
type HostClient = lomi_platform::unix::LocalClient;
#[cfg(windows)]
type HostClient = lomi_platform::windows::LocalClient;

const MAX_INPUT_BYTES: usize = 512;
const NAME_MAX_CHARS: usize = 40;
const DEFAULT_NAME: &str = "lomi-desktop";
const WEB_LINK: &str = "https://remote.lomi.dev/pair#";
/// Quiet zone around the QR code, in modules (ISO/IEC 18004 asks for 4).
const QR_BORDER: i32 = 4;

static WATCHING: AtomicBool = AtomicBool::new(false);
/// A canonical code from a `lomi://pair` link the window has not read yet.
static PENDING_LINK: Mutex<Option<(Zeroizing<String>, Instant)>> = Mutex::new(None);
const LINK_TTL: Duration = Duration::from_secs(60);

// ---- pure helpers ----

/// A bare code, `https://…/pair#CODE` or `lomi://pair?code=CODE` to the canonical code (§5.2).
fn parse_input(input: &str) -> Option<String> {
    let input = input.trim();
    if input.len() > MAX_INPUT_BYTES {
        return None;
    }
    let tail = if input.starts_with("https://") {
        let (head, fragment) = input.split_once('#')?;
        head.ends_with("/pair").then_some(fragment)?
    } else if input.starts_with("lomi://") {
        return pair_link_code(&tauri::Url::parse(input).ok()?);
    } else {
        input
    };
    crypto::parse_code(tail).map(|c| c.as_str().to_owned())
}

/// The failure code of a redeem that got a 200: the server holds a pair this device has not
/// verified, so `deleted` says whether it was taken back (`PAIR_UNVERIFIED` when it was not).
fn redeem_failure(error: &str, deleted: bool) -> String {
    match (deleted, error) {
        (false, _) => "PAIR_UNVERIFIED".into(),
        (true, "PROOF") => "CODE_MISMATCH".into(),
        (true, other) => other.to_owned(),
    }
}

/// The pending link code unless it is older than `LINK_TTL`; always clears the slot.
fn take_fresh(slot: &mut Option<(Zeroizing<String>, Instant)>, now: Instant) -> Option<String> {
    let (code, at) = slot.take()?;
    (now.saturating_duration_since(at) < LINK_TTL).then(|| code.as_str().to_owned())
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

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The 16 raw bytes of a dashed account UUID.
fn uuid_bytes(uuid: &str) -> Option<[u8; 16]> {
    let digits: Vec<u8> = uuid
        .bytes()
        .filter(|b| *b != b'-')
        .map(|b| (b as char).to_digit(16).map(|d| d as u8))
        .collect::<Option<_>>()?;
    if digits.len() != 32 {
        return None;
    }
    let mut out = [0u8; 16];
    for (o, p) in out.iter_mut().zip(digits.chunks(2)) {
        *o = p[0] << 4 | p[1];
    }
    Some(out)
}

/// The QR code of `text` (ECC medium) as one SVG path in module units, quiet zone included in
/// `size`. Horizontal runs of dark modules are merged.
fn qr_path(text: &str) -> Result<(u32, String), String> {
    use qrcodegen::{QrCode, QrCodeEcc};
    let qr = QrCode::encode_text(text, QrCodeEcc::Medium).map_err(|_| "QR_FAILED".to_owned())?;
    let mut path = String::new();
    for y in 0..qr.size() {
        let mut x = 0;
        while x < qr.size() {
            if !qr.get_module(x, y) {
                x += 1;
                continue;
            }
            let start = x;
            while x < qr.size() && qr.get_module(x, y) {
                x += 1;
            }
            let run = x - start;
            path.push_str(&format!(
                "M{} {}h{run}v1h-{run}z",
                start + QR_BORDER,
                y + QR_BORDER
            ));
        }
    }
    Ok(((qr.size() + 2 * QR_BORDER) as u32, path))
}

fn device_fingerprint(info: &super::DeviceInfo) -> Result<[u8; 32], String> {
    let signed: SignedBundle =
        serde_json::from_value(info.bundle.clone()).map_err(|_| "DEVICE_UNAVAILABLE".to_owned())?;
    signed
        .bundle
        .fingerprint()
        .map_err(|_| "DEVICE_UNAVAILABLE".to_owned())
}

fn create_call(
    access: &PairAccess,
    name: &str,
    device_id: &str,
    fingerprint: &[u8; 32],
) -> Result<LocalCall, String> {
    serde_json::from_value(json!({
        "method": "pair.code.create",
        "params": {
            "access": access,
            "name": name,
            "device": { "deviceId": device_id, "fingerprint": hex(fingerprint) },
            "operatorIntent": "confirmed",
        },
    }))
    .map_err(|_| "INVALID_ARGUMENT".to_owned())
}

/// The other member's name in a redeem answer (`you` is this device's slot).
fn partner_name(body: &Value) -> String {
    let you = &body["pair"]["you"];
    body["pair"]["members"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|m| m["slot"] != *you)
        .and_then(|m| m["name"].as_str())
        .unwrap_or_default()
        .to_owned()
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
            check: text(&pair["check"]),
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

/// `{deviceId, pair, host, check}`; `pair` is the server's `GET /remote/pair` value, `host` the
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
    let pair_id = pair["pairId"].as_str();
    let host_check = host
        .as_ref()
        .filter(|h| pair_id.is_some() && h["pair"]["pairId"].as_str() == pair_id)
        .and_then(|h| h["pair"]["check"].as_str().map(str::to_owned));
    let check = match host_check {
        Some(check) => Some(check),
        None => ask(&tx, Cmd::PairState)
            .await?
            .filter(|p| pair_id == Some(p.pair_id.as_str()))
            .and_then(|p| p.check),
    };
    Ok(json!({ "deviceId": ids.device, "pair": pair, "host": host, "check": check }))
}

/// `{code: {code, expiresAt, access}, link, qr: {size, path}}`. Errors: `PAIR_EXISTS`,
/// `HOST_UNAVAILABLE` (the Host is signed out or offline), else the error text.
#[tauri::command]
pub(crate) async fn remote_pair_code_create(
    window: Window,
    webview: Webview,
    app: tauri::AppHandle,
    core: State<'_, RemoteCore>,
    auth: State<'_, AuthController>,
    access: PairAccess,
    name: String,
) -> Result<Value, String> {
    trusted(&window, &webview)?;
    let name = validate_name(&name)?;
    let tx = core.sender(&app, &auth)?;
    let ids = ask(&tx, Cmd::Ids)
        .await?
        .ok_or("REMOTE_NOT_READY".to_owned())?;
    let (info, _seed) = registered_device(&core, &auth, &ids).await?;
    let call = create_call(&access, &name, &ids.device, &device_fingerprint(&info)?)?;
    let handle = app.clone();
    let code = blocking(
        move || match host_call(&handle, call, true, "PAIR_EXISTS")? {
            LocalResult::PairCode(code) => {
                serde_json::to_value(code).map_err(|_| "HOST_ERROR".to_owned())
            }
            _ => Err("HOST_ERROR".into()),
        },
    )
    .await?;
    start_watch(&app);
    let link = format!("{WEB_LINK}{}", code["code"].as_str().unwrap_or_default());
    let (size, path) = qr_path(&link)?;
    Ok(json!({ "code": code, "link": link, "qr": { "size": size, "path": path } }))
}

#[tauri::command]
pub(crate) async fn remote_pair_code_cancel(
    window: Window,
    webview: Webview,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    trusted(&window, &webview)?;
    blocking(move || {
        host_call(&app, LocalCall::PairCodeCancel {}, false, "HOST_ERROR").and_then(status_json)
    })
    .await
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

/// The owner saw the same security code on both devices: the Host grants the chosen access.
#[tauri::command]
pub(crate) async fn remote_pair_confirm(
    window: Window,
    webview: Webview,
    app: tauri::AppHandle,
    pair_id: String,
) -> Result<Value, String> {
    trusted(&window, &webview)?;
    let call: LocalCall = serde_json::from_value(json!({
        "method": "pair.confirm",
        "params": { "pairId": pair_id, "operatorIntent": "confirmed" },
    }))
    .map_err(|_| "INVALID_ARGUMENT".to_owned())?;
    blocking(move || host_call(&app, call, false, "HOST_ERROR").and_then(status_json)).await
}

/// Redeems a code typed or scanned on this desktop: `{check, partnerName}`.
#[tauri::command]
pub(crate) async fn remote_pair_redeem(
    window: Window,
    webview: Webview,
    app: tauri::AppHandle,
    core: State<'_, RemoteCore>,
    auth: State<'_, AuthController>,
    input: String,
    name: String,
) -> Result<Value, String> {
    trusted(&window, &webview)?;
    let code = parse_input(&input).ok_or("PAIR_CODE_INVALID".to_owned())?;
    let code = zeroize::Zeroizing::new(code);
    let name = validate_name(&name)?;
    let tx = core.sender(&app, &auth)?;
    let ids = ask(&tx, Cmd::Ids)
        .await?
        .ok_or("REMOTE_NOT_READY".to_owned())?;
    let (info, _seed) = registered_device(&core, &auth, &ids).await?;
    let device_fp = device_fingerprint(&info)?;
    let account = uuid_bytes(&ids.account).ok_or("REMOTE_NOT_READY".to_owned())?;
    let canonical = crypto::parse_code(&code).ok_or("PAIR_CODE_INVALID".to_owned())?;
    let key = PairKey::derive(&canonical, &account);
    let body = serde_json::to_vec(&json!({
        "lookup": hex(&key.lookup()),
        "deviceProof": hex(&key.device_proof(&device_fp, &crypto::NONE)),
        "name": name,
        // The desktop cannot read its embedded Host's full fingerprint over IPC, so no
        // reverse access is requested here.
        "hostId": null,
    }))
    .map_err(|_| "INVALID_ARGUMENT".to_owned())?;
    let (status, answer) =
        request(&auth, reqwest::Method::POST, "/remote/pair/redeem", body).await?;
    if status != 200 {
        return Err(map_server_error(status, &answer));
    }
    let parsed: Value = serde_json::from_slice(&answer).unwrap_or_default();
    let verified = match ask(&tx, |reply| Cmd::PairRedeem {
        code: code.clone(),
        device_fp,
        body: answer,
        reply,
    })
    .await
    {
        Ok(result) => result,
        Err(e) => Err(e),
    };
    match verified {
        Ok(check) => {
            let _ = tx.send(Cmd::Renew);
            Ok(json!({ "check": check, "partnerName": partner_name(&parsed) }))
        }
        Err(e) => {
            // The server holds a pair this device could not verify: take it back (one retry).
            let mut deleted = false;
            for _ in 0..2 {
                if let Ok((200 | 404, _)) =
                    request(&auth, reqwest::Method::DELETE, "/remote/pair", Vec::new()).await
                {
                    deleted = true;
                    break;
                }
            }
            Err(redeem_failure(&e, deleted))
        }
    }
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

/// The canonical code of a `lomi://pair` link opened before the window listened; cleared on read.
#[tauri::command]
pub(crate) fn remote_pair_take_link(
    window: Window,
    webview: Webview,
) -> Result<Option<String>, String> {
    trusted(&window, &webview)?;
    Ok(PENDING_LINK
        .lock()
        .ok()
        .and_then(|mut p| take_fresh(&mut p, Instant::now())))
}

/// `lomi://pair?code=X`: remembers the code, tells the window and opens Settings → Remote.
pub(crate) fn open_link(app: &tauri::AppHandle, url: &tauri::Url) {
    let Some(code) = pair_link_code(url) else {
        return;
    };
    if app.state::<AuthController>().remote_core_identity() == CoreIdentity::SignedOut {
        return;
    }
    if let Ok(mut pending) = PENDING_LINK.lock() {
        *pending = Some((Zeroizing::new(code.clone()), Instant::now()));
    }
    let _ = app.emit_to("main", "remote-pair-link", code);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ =
            crate::settings_window::request_checked(&app, Some("remote".into()), || Ok(())).await;
    });
}

fn pair_link_code(url: &tauri::Url) -> Option<String> {
    if url.scheme() != "lomi" || url.host_str() != Some("pair") {
        return None;
    }
    let (_, code) = url.query_pairs().find(|(k, _)| k == "code")?;
    crypto::parse_code(&code).map(|c| c.as_str().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redeem_input_accepts_codes_and_the_three_links() {
        for input in [
            "K7Q4M2XD",
            " k7q4-m2xd ",
            "K7Q4 M2XD",
            "https://remote.lomi.dev/pair#K7Q4M2XD",
            "https://mobile.lomi.dev/pair#K7Q4-M2XD",
            "lomi://pair?code=K7Q4M2XD",
            "lomi://pair?code=k7q4m2xd&x=1",
            "lomi://pair?code=K7Q4M2XD#frag",
        ] {
            assert_eq!(parse_input(input).as_deref(), Some("K7Q4M2XD"), "{input}");
        }
        // O, I and L are read as 0, 1 and 1.
        assert_eq!(parse_input("OOOO-IIII").as_deref(), Some("00001111"));
        for input in [
            "",
            "K7Q4M2X",
            "K7Q4M2XDD",
            "K7Q4M2XU",
            "lomi://pair?code=",
            "lomi://pair#K7Q4M2XD",
            "lomi://other?code=K7Q4M2XD",
            "http://remote.lomi.dev/pair#K7Q4M2XD",
            "https://remote.lomi.dev/other#K7Q4M2XD",
            "https://remote.lomi.dev/pair?code=K7Q4M2XD",
            "https://remote.lomi.dev/pair",
            "x#K7Q4M2XD",
            "x?code=K7Q4M2XD",
            &"A".repeat(600),
        ] {
            assert_eq!(parse_input(input), None, "{input}");
        }
    }

    #[test]
    fn a_failed_redeem_maps_to_the_right_code() {
        assert_eq!(redeem_failure("PROOF", true), "CODE_MISMATCH");
        assert_eq!(redeem_failure("wiped", true), "wiped");
        assert_eq!(redeem_failure("REMOTE_NOT_READY", true), "REMOTE_NOT_READY");
        assert_eq!(redeem_failure("PROOF", false), "PAIR_UNVERIFIED");
        assert_eq!(redeem_failure("wiped", false), "PAIR_UNVERIFIED");
    }

    #[test]
    fn a_pending_link_is_read_once_and_expires() {
        let t0 = Instant::now();
        let mut slot = Some((Zeroizing::new("K7Q4M2XD".to_owned()), t0));
        assert_eq!(
            take_fresh(&mut slot, t0 + Duration::from_secs(59)).as_deref(),
            Some("K7Q4M2XD")
        );
        assert_eq!(take_fresh(&mut slot, t0), None);
        slot = Some((Zeroizing::new("K7Q4M2XD".to_owned()), t0));
        assert_eq!(take_fresh(&mut slot, t0 + LINK_TTL), None);
        assert!(slot.is_none());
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
    fn the_qr_path_has_a_quiet_zone_and_modules() {
        let (size, path) = qr_path("https://remote.lomi.dev/pair#K7Q4M2XD").unwrap();
        assert!(
            size > 2 * QR_BORDER as u32 && (size - 2 * QR_BORDER as u32 - 17).is_multiple_of(4)
        );
        assert!(path.starts_with(&format!("M{QR_BORDER} {QR_BORDER}h")));
        // Every run stays inside the symbol, never in the quiet zone.
        let limit = size as i32 - QR_BORDER;
        for run in path.split('M').skip(1) {
            let (x, rest) = run.split_once(' ').unwrap();
            let (y, rest) = rest.split_once('h').unwrap();
            let len: i32 = rest.split('v').next().unwrap().parse().unwrap();
            let (x, y): (i32, i32) = (x.parse().unwrap(), y.parse().unwrap());
            assert!(x >= QR_BORDER && y >= QR_BORDER && y < limit && x + len <= limit);
        }
    }

    #[test]
    fn the_account_uuid_becomes_sixteen_bytes() {
        let bytes = uuid_bytes("6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7").unwrap();
        assert_eq!(bytes[0], 0x6f);
        assert_eq!(bytes[15], 0xf7);
        assert_eq!(uuid_bytes("acc-1"), None);
    }

    #[test]
    fn the_create_call_matches_the_ipc_wire() {
        let access = PairAccess::preset(lomi_remote_protocol::AccessPreset::View).unwrap();
        let call = create_call(
            &access,
            "woro-macbook",
            "0d1e2f3a-4b5c-4d6e-8f7a-8b9c0d1e2f3a",
            &[7; 32],
        )
        .unwrap();
        assert!(matches!(call, LocalCall::PairCodeCreate(_)));
        assert!(create_call(&access, "x", "not-a-uuid", &[7; 32]).is_err());
    }

    #[test]
    fn deep_links_carry_only_the_pair_scheme_and_a_valid_code() {
        let code = |u: &str| pair_link_code(&tauri::Url::parse(u).unwrap());
        assert_eq!(
            code("lomi://pair?code=K7Q4M2XD").as_deref(),
            Some("K7Q4M2XD")
        );
        assert_eq!(
            code("lomi://pair?code=k7q4-m2xd").as_deref(),
            Some("K7Q4M2XD")
        );
        assert_eq!(code("lomi://other?code=K7Q4M2XD"), None);
        assert_eq!(code("https://pair/?code=K7Q4M2XD"), None);
        assert_eq!(code("lomi://pair?code=bad"), None);
    }

    #[test]
    fn the_partner_is_the_member_that_is_not_you() {
        let body = json!({ "pair": { "you": 2, "members": [
            { "slot": 1, "name": "woro-server" }, { "slot": 2, "name": "woro-macbook" }] } });
        assert_eq!(partner_name(&body), "woro-server");
    }
}
