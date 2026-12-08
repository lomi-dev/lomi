use lomi_remote_crypto_canonical::sig;
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::{ipc::Channel, Emitter, Manager, Resource, ResourceId, Webview, Window};
use tauri_plugin_updater::UpdaterExt;

const CHECK_TIMEOUT: Duration = Duration::from_secs(15);
const NETWORK_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMetadata {
    rid: tauri::ResourceId,
    current_version: String,
    version: String,
    body: Option<String>,
    raw_json: serde_json::Value,
}

fn configure_client(client: reqwest::ClientBuilder, timeout: Duration) -> reqwest::ClientBuilder {
    // A read timeout resets on each chunk, so slow downloads can still finish.
    client.connect_timeout(timeout).read_timeout(timeout)
}

const RELEASE_DOWNLOADS: &str = "https://github.com/lomi-dev/lomi/releases/download/";

/// `latest.json` is not signed, only the artifact is. Accept an update only when
/// its artifact lives in the release of the version it claims, so a replayed
/// older build cannot pose as a newer one. Audit 2026-12: D1-9, X1-2.
fn artifact_matches_version(download: &str, version: &str) -> bool {
    let Some(rest) = download.strip_prefix(RELEASE_DOWNLOADS) else {
        return false;
    };
    // shortcut: asset names such as Lomi_aarch64.app.tar.gz carry no version, so
    // only the release tag binds the version; upgrade by checking the unpacked build.
    let mut parts = rest.split('/');
    !version.is_empty()
        && parts.next() == Some(format!("v{version}").as_str())
        && parts.next().is_some_and(|file| !file.is_empty())
        && parts.next().is_none()
}

#[tauri::command]
pub async fn check_app_update(
    window: Window,
    webview: Webview,
) -> Result<Option<UpdateMetadata>, String> {
    crate::files::main_window(&window)?;
    let updater = webview
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        .configure_client(|client| configure_client(client, NETWORK_TIMEOUT))
        .build()
        .map_err(|error| error.to_string())?;
    let update = updater.check().await.map_err(|error| error.to_string())?;
    if let Some(update) = &update {
        if !artifact_matches_version(update.download_url.as_str(), &update.version) {
            return Err("The update is not published under its own version.".into());
        }
    }
    Ok(update.map(|update| UpdateMetadata {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        body: update.body.clone(),
        raw_json: update.raw_json.clone(),
        // Retain Tauri's signed download, installation and resource cleanup.
        rid: webview.resources_table().add(update),
    }))
}

/// Error the webview maps to its own translated text; no PQ signature means no install.
const PQ_REFUSED: &str = "pq-signature-invalid";

/// Composite (Ed25519 + ML-DSA-65) public key of the `lomi-desktop` release key pair.
/// PLACEHOLDER: the owner generates and pastes the production key; see
/// lomi-remote/release/PQ-KEYS.md (spec pq-crypto.md section 6, D17).
/// While it is all zeros it is not a valid key, so every update is refused.
const RELEASE_PUBLIC_KEY: [u8; sig::PUBLIC_KEY_LEN] = [0; sig::PUBLIC_KEY_LEN];

/// `CBOR ["lomi-release", "desktop-artifact", SHA-256(artifact)]` (spec section 6).
fn release_message(artifact: &[u8]) -> Vec<u8> {
    let mut m = vec![0x83, 0x6c];
    m.extend(b"lomi-release");
    m.push(0x70);
    m.extend(b"desktop-artifact");
    m.extend([0x58, 0x20]);
    m.extend(Sha256::digest(artifact));
    m
}

fn verify_release(public_key: &[u8], artifact: &[u8], signature: &[u8]) -> Result<(), String> {
    sig::verify(public_key, &release_message(artifact), signature)
        .map_err(|_| PQ_REFUSED.to_owned())
}

/// `<artifact URL>.pqsig`, at most one signature long.
async fn fetch_signature(artifact_url: &str) -> Result<Vec<u8>, String> {
    let client = configure_client(reqwest::Client::builder(), NETWORK_TIMEOUT)
        .build()
        .map_err(|error| error.to_string())?;
    let mut response = client
        .get(format!("{artifact_url}.pqsig"))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| PQ_REFUSED)?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| PQ_REFUSED)? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > sig::SIGNATURE_LEN {
            return Err(PQ_REFUSED.into());
        }
    }
    Ok(bytes)
}

/// Downloaded bytes that passed both minisign and the PQ signature; only these can be installed.
struct VerifiedUpdate(Vec<u8>);
impl Resource for VerifiedUpdate {}

#[derive(serde::Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum DownloadEvent {
    #[serde(rename_all = "camelCase")]
    Started { content_length: Option<u64> },
    #[serde(rename_all = "camelCase")]
    Progress { chunk_length: usize },
}

#[tauri::command]
pub async fn download_app_update(
    window: Window,
    webview: Webview,
    rid: ResourceId,
    on_event: Channel<DownloadEvent>,
) -> Result<ResourceId, String> {
    crate::files::main_window(&window)?;
    let update = webview
        .resources_table()
        .get::<tauri_plugin_updater::Update>(rid)
        .map_err(|error| error.to_string())?;
    let mut started = false;
    let bytes = update
        .download(
            |chunk, total| {
                if !started {
                    started = true;
                    let _ = on_event.send(DownloadEvent::Started {
                        content_length: total,
                    });
                }
                let _ = on_event.send(DownloadEvent::Progress {
                    chunk_length: chunk,
                });
            },
            || {},
        )
        .await
        .map_err(|error| error.to_string())?;
    let signature = fetch_signature(update.download_url.as_str()).await?;
    verify_release(&RELEASE_PUBLIC_KEY, &bytes, &signature)?;
    Ok(webview.resources_table().add(VerifiedUpdate(bytes)))
}

#[tauri::command]
pub fn install_app_update(
    window: Window,
    webview: Webview,
    rid: ResourceId,
    bytes_rid: ResourceId,
) -> Result<(), String> {
    crate::files::main_window(&window)?;
    let update = webview
        .resources_table()
        .get::<tauri_plugin_updater::Update>(rid)
        .map_err(|error| error.to_string())?;
    let verified = webview
        .resources_table()
        .get::<VerifiedUpdate>(bytes_rid)
        .map_err(|error| error.to_string())?;
    update
        .install(&verified.0)
        .map_err(|error| error.to_string())?;
    let _ = webview.resources_table().close(bytes_rid);
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateEnvironment {
    linux_instruction: Option<String>,
}

#[cfg(target_os = "linux")]
fn linux_instruction(flatpak: bool, os_release: &str, source_package: bool) -> String {
    if flatpak {
        return "flatpak update".into();
    }
    let arch = os_release.lines().any(|line| {
        line.split_once('=').is_some_and(|(key, value)| {
            matches!(key, "ID" | "ID_LIKE")
                && value
                    .trim_matches(['\"', '\''])
                    .split_whitespace()
                    .any(|id| id == "arch")
        })
    });
    if arch {
        return format!(
            "yay -Syu {}",
            if source_package { "lomi" } else { "lomi-bin" }
        );
    }
    "Download the latest package from GitHub Releases and reinstall it with your distribution’s package manager, or replace your AppImage.".into()
}

#[tauri::command]
pub fn update_environment(window: Window) -> Result<UpdateEnvironment, String> {
    crate::files::main_window(&window)?;
    #[cfg(target_os = "linux")]
    let instruction = {
        let flatpak = std::env::var_os("FLATPAK_ID").is_some()
            || std::path::Path::new("/.flatpak-info").exists();
        let os_release = std::fs::read_to_string("/etc/os-release").unwrap_or_default();
        let source_package = !flatpak
            && std::process::Command::new("pacman")
                .args(["-Qq", "lomi"])
                .output()
                .is_ok_and(|output| output.status.success());
        Some(linux_instruction(flatpak, &os_release, source_package))
    };
    #[cfg(not(target_os = "linux"))]
    let instruction = None;
    Ok(UpdateEnvironment {
        linux_instruction: instruction,
    })
}

#[tauri::command]
pub fn request_update_check(window: Window, app: tauri::AppHandle) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Update checks can only be requested from settings.".into());
    }
    let main = app.get_window("main").ok_or("The workspace is not open.")?;
    main.unminimize().map_err(|error| error.to_string())?;
    main.show().map_err(|error| error.to_string())?;
    main.set_focus().map_err(|error| error.to_string())?;
    app.emit_to("main", "check-for-updates", ())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn restart_after_update(window: Window, app: tauri::AppHandle) -> Result<(), String> {
    crate::files::main_window(&window)?;
    if cfg!(target_os = "linux") {
        return Err("Linux updates are managed outside the application.".into());
    }
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::artifact_matches_version as matches;
    use super::*;

    fn test_key() -> sig::SigningKey {
        sig::SigningKey::from_seeds(&[1; 32], &[2; 32])
    }

    #[test]
    fn release_message_has_the_spec_encoding() {
        let m = release_message(b"x");
        assert_eq!(&m[..14], b"\x83\x6clomi-release");
        assert_eq!(&m[14..31], b"\x70desktop-artifact");
        assert_eq!(&m[31..33], [0x58, 0x20]);
        assert_eq!(m.len(), 65);
    }

    #[test]
    fn only_a_valid_signature_of_the_artifact_passes() {
        let key = test_key();
        let pk = key.public_key().to_bytes();
        let good = key.sign(&release_message(b"app"));
        assert!(verify_release(&pk, b"app", &good).is_ok());
        assert_eq!(verify_release(&pk, b"other", &good), Err(PQ_REFUSED.into()));
        assert!(verify_release(&pk, b"app", &[]).is_err());
        assert!(verify_release(&pk, b"app", &good[..good.len() - 1]).is_err());
        let wrong = sig::SigningKey::from_seeds(&[3; 32], &[4; 32]);
        assert!(verify_release(&pk, b"app", &wrong.sign(&release_message(b"app"))).is_err());
        // A signature of another kind of artifact does not transfer.
        let mut other = release_message(b"app");
        other[15] = b'D';
        assert!(verify_release(&pk, b"app", &key.sign(&other)).is_err());
    }

    #[test]
    fn the_placeholder_key_refuses_everything() {
        let sig = test_key().sign(&release_message(b"app"));
        assert!(verify_release(&RELEASE_PUBLIC_KEY, b"app", &sig).is_err());
    }

    const BASE: &str = "https://github.com/lomi-dev/lomi/releases/download";

    #[test]
    fn an_older_artifact_cannot_pose_as_a_newer_version() {
        assert!(matches(
            &format!("{BASE}/v0.9.0/Lomi_0.9.0_x64-setup.exe"),
            "0.9.0"
        ));
        assert!(matches(
            &format!("{BASE}/v0.9.0/Lomi_0.9.0_aarch64.app.tar.gz"),
            "0.9.0"
        ));
        // latest.json claims 99.0.0 but points at an older signed build.
        assert!(!matches(
            &format!("{BASE}/v0.5.0/Lomi_0.5.0_x64-setup.exe"),
            "99.0.0"
        ));
        assert!(!matches(
            &format!("{BASE}/v0.5.0/Lomi_aarch64.app.tar.gz"),
            "99.0.0"
        ));
        assert!(matches(
            &format!("{BASE}/v0.9.0/Lomi_aarch64.app.tar.gz"),
            "0.9.0"
        ));
        assert!(!matches(
            "https://evil.example/v0.9.0/Lomi_0.9.0_x64-setup.exe",
            "0.9.0"
        ));
    }
}
