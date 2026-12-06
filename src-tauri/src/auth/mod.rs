mod callback;
mod config;
pub(crate) mod controller;
pub(crate) mod http;
mod storage;

pub use controller::AuthController;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State, Webview, Window};

pub const STATE_CHANGED_EVENT: &str = "auth-state-changed";

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AuthStorage {
    Persistent,
    Session,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum AuthStatus {
    Unavailable,
    SignedOut,
    Authorizing,
    Checking,
    SignedIn,
    Offline,
    StorageLocked,
    Error,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthUser {
    pub(super) id: String,
    pub(super) display_name: String,
    pub(super) email: String,
    pub(super) github_login: String,
    pub(super) status: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthSession {
    pub(super) id: String,
    pub(super) expires_at: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSession {
    pub(super) id: String,
    pub(super) kind: String,
    pub(super) created_at: String,
    pub(super) updated_at: String,
    pub(super) expires_at: String,
    pub(super) is_current: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RevokeOutcome {
    Revoked,
    ReauthRequired,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthAttempt {
    pub(super) id: String,
    pub(super) expires_at: String,
    /// `XXXX-XXXX` the browser consent page shows for the same request (audit S1-2).
    pub(super) code: String,
}

/// Same value as the server's `loginFingerprint(state)`: SHA-256 of `lomi-desktop-login:<state>`, first 8 hex digits upper-case.
pub(super) fn login_fingerprint(state: &str) -> String {
    let hash = ring::digest::digest(
        &ring::digest::SHA256,
        format!("lomi-desktop-login:{state}").as_bytes(),
    );
    let hex: String = hash.as_ref()[..4]
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect();
    format!("{}-{}", &hex[..4], &hex[4..])
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_sign_in_code_matches_the_server_function() {
        // Computed with the server's `loginFingerprint("test-state")`.
        assert_eq!(super::login_fingerprint("test-state"), "6D3C-F266");
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthState {
    pub revision: u64,
    pub status: AuthStatus,
    pub user: Option<AuthUser>,
    pub session: Option<AuthSession>,
    pub attempt: Option<AuthAttempt>,
    pub storage: Option<AuthStorage>,
    pub message: Option<String>,
    pub remote_revocation_confirmed: Option<bool>,
}

impl AuthState {
    pub(super) fn new(status: AuthStatus, message: Option<String>) -> Self {
        Self {
            revision: 0,
            status,
            user: None,
            session: None,
            attempt: None,
            storage: None,
            message,
            remote_revocation_confirmed: None,
        }
    }
}

fn trusted_account_window(window: &Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Account access is available only to Lomi application windows.".into())
    }
}

fn auth_state_window(window: &Window, webview: &Webview) -> Result<(), String> {
    crate::shared_host::trusted_full_window(window, webview)?;
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Account state is available only to first-party desktop windows.".into())
    }
}

fn settings_window(window: &Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Account management is available only in Settings.".into())
    }
}

#[tauri::command(rename_all = "camelCase")]
pub fn auth_get_state(
    window: Window,
    webview: Webview,
    controller: State<'_, AuthController>,
) -> Result<AuthState, String> {
    auth_state_window(&window, &webview)?;
    Ok(controller.snapshot())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn auth_begin_login(
    window: Window,
    controller: State<'_, AuthController>,
    storage: AuthStorage,
) -> Result<AuthState, String> {
    trusted_account_window(&window)?;
    Ok(controller.begin_login(storage).await)
}

// Async: sync commands run on the main thread, and opening the browser can stall it.
#[tauri::command(rename_all = "camelCase")]
pub async fn auth_open_verification(
    window: Window,
    app: AppHandle,
    controller: State<'_, AuthController>,
    attempt_id: String,
) -> Result<AuthState, String> {
    trusted_account_window(&window)?;
    controller.open_verification(&app, &attempt_id)?;
    Ok(controller.snapshot())
}

#[tauri::command(rename_all = "camelCase")]
pub fn auth_cancel_login(
    window: Window,
    controller: State<'_, AuthController>,
    attempt_id: String,
) -> Result<AuthState, String> {
    settings_window(&window)?;
    Ok(controller.cancel_login(&attempt_id))
}

#[tauri::command(rename_all = "camelCase")]
pub async fn auth_refresh_state(
    window: Window,
    controller: State<'_, AuthController>,
) -> Result<AuthState, String> {
    trusted_account_window(&window)?;
    Ok(controller.refresh_state().await)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn auth_sign_out(
    window: Window,
    controller: State<'_, AuthController>,
) -> Result<AuthState, String> {
    trusted_account_window(&window)?;
    Ok(controller.sign_out().await)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn auth_list_sessions(
    window: Window,
    controller: State<'_, AuthController>,
) -> Result<Vec<AccountSession>, String> {
    settings_window(&window)?;
    controller.list_account_sessions().await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn auth_revoke_session(
    window: Window,
    controller: State<'_, AuthController>,
    session_id: String,
) -> Result<RevokeOutcome, String> {
    settings_window(&window)?;
    controller.revoke_account_session(&session_id).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn auth_revoke_all_sessions(
    window: Window,
    controller: State<'_, AuthController>,
) -> Result<RevokeOutcome, String> {
    settings_window(&window)?;
    controller.revoke_all_account_sessions().await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn auth_open_account_portal(
    window: Window,
    app: AppHandle,
    controller: State<'_, AuthController>,
) -> Result<AuthState, String> {
    trusted_account_window(&window)?;
    controller.open_account_portal(&app)?;
    Ok(controller.snapshot())
}

pub(super) fn safe_text(value: &str, limit: usize) -> String {
    value
        .chars()
        .filter(|character| !character.is_control())
        .take(limit)
        .collect::<String>()
        .trim()
        .to_string()
}
