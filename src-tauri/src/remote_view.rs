//! The separate remote workspace window: same webview entry, one workspace, its own tunnel.

use ring::rand::SecureRandom;
use tauri::{Webview, Window};

fn validate_window_label(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
    {
        Err("Remote access is unavailable in this webview.".into())
    } else {
        Ok(())
    }
}

pub(crate) fn is_remote_view_window_label(value: &str) -> bool {
    value.strip_prefix("remoteview").is_some_and(|identity| {
        identity.len() == 32
            && identity
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

#[derive(Clone)]
struct FirstPartyWebviewOrigin {
    scheme: String,
    host: String,
    port: Option<u16>,
}

impl FirstPartyWebviewOrigin {
    fn from_url(url: &tauri::Url) -> Option<Self> {
        if !is_first_party_entry_path(url) || !url.username().is_empty() || url.password().is_some()
        {
            return None;
        }
        Some(Self {
            scheme: url.scheme().to_owned(),
            host: url.host_str()?.to_ascii_lowercase(),
            port: url.port(),
        })
    }

    fn allows(&self, url: &tauri::Url) -> bool {
        is_first_party_entry_path(url)
            && url.username().is_empty()
            && url.password().is_none()
            && url.scheme() == self.scheme
            && url
                .host_str()
                .is_some_and(|host| host.eq_ignore_ascii_case(&self.host))
            && url.port() == self.port
    }
}

fn is_first_party_entry_path(url: &tauri::Url) -> bool {
    // `tauri://localhost` (a non-special scheme) has an empty path, not "/".
    matches!(url.path(), "" | "/" | "/index.html")
}

/// The window config of one workspace view, derived from the main window's.
fn view_window_config(
    mut config: tauri::utils::config::WindowConfig,
    label: String,
    host_id: &str,
    workspace_id: &str,
    thread_id: Option<&str>,
) -> Result<tauri::utils::config::WindowConfig, String> {
    if !valid_uuid(host_id) || !valid_uuid(workspace_id) || !thread_id.is_none_or(valid_thread) {
        return Err("Invalid remote workspace reference.".into());
    }
    validate_window_label(&label)?;
    config.create = false;
    config.label = label;
    config.title = "Remote workspace".into();
    config.url = tauri::WebviewUrl::App(
        match thread_id {
            Some(thread) => {
                format!("index.html?host={host_id}&workspace={workspace_id}&thread={thread}")
            }
            None => format!("index.html?host={host_id}&workspace={workspace_id}"),
        }
        .into(),
    );
    config.decorations = true;
    config.transparent = false;
    // The main window's overlay title bar and clear background (macOS config)
    // would put the traffic lights over the view and show windows behind it.
    config.title_bar_style = tauri::TitleBarStyle::Visible;
    config.hidden_title = false;
    config.background_color = None;
    config.visible = true;
    Ok(config)
}

fn open_view_window<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    config: &tauri::utils::config::WindowConfig,
    app_origin: FirstPartyWebviewOrigin,
) -> Result<(), String> {
    tauri::WebviewWindowBuilder::from_config(app, config)
        .map_err(|e| format!("The remote workspace window could not be prepared: {e}"))?
        .on_navigation(move |url| app_origin.allows(url))
        .build()
        .map_err(|e| format!("The remote workspace window could not be opened: {e}"))?;
    Ok(())
}

// Async so the window is built off the main thread; a sync command can deadlock the build.
#[tauri::command]
pub async fn remote_v2_open_view(
    window: Window,
    webview: Webview,
    app: tauri::AppHandle,
    host_id: String,
    workspace_id: String,
    thread_id: Option<String>,
) -> Result<(), String> {
    crate::shared_host::trusted_full_window(&window, &webview)?;
    let source_url = webview
        .url()
        .map_err(|_| "The desktop application URL is unavailable.")?;
    let app_origin = FirstPartyWebviewOrigin::from_url(&source_url).ok_or_else(|| {
        format!(
            "Remote workspace windows require the first-party application page (this one is {}://{}{}).",
            source_url.scheme(),
            source_url.host_str().unwrap_or("-"),
            source_url.path()
        )
    })?;
    let base = app
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == "main")
        .cloned()
        .ok_or("The desktop window configuration is unavailable.")?;
    let label = format!("remoteview{}", new_uuid()?.replace('-', ""));
    let config = view_window_config(base, label, &host_id, &workspace_id, thread_id.as_deref())?;
    let result = open_view_window(&app, &config, app_origin);
    if let Err(error) = &result {
        eprintln!("remote_v2_open_view: {error}");
    }
    result
}

fn new_uuid() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    ring::rand::SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "Secure randomness is unavailable.")?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}

/// A chat thread id of the Host: 32 hex characters, never a path or a query.
fn valid_thread(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn valid_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

#[cfg(test)]
mod tests {
    use super::{
        is_remote_view_window_label, open_view_window, view_window_config, FirstPartyWebviewOrigin,
    };

    const HOST: &str = "11111111-1111-4111-8111-111111111111";
    const WORKSPACE: &str = "22222222-2222-4222-8222-222222222222";

    #[test]
    fn a_view_window_opens_for_valid_ids_and_not_for_others() {
        let app = tauri::test::mock_app();
        let base = tauri::utils::config::WindowConfig {
            label: "main".into(),
            ..Default::default()
        };
        let label = format!("remoteview{}", "a".repeat(32));
        let config =
            view_window_config(base.clone(), label.clone(), HOST, WORKSPACE, None).unwrap();
        let origin = FirstPartyWebviewOrigin::from_url(
            &tauri::Url::parse("tauri://localhost/index.html").unwrap(),
        )
        .unwrap();
        open_view_window(app.handle(), &config, origin).unwrap();
        assert!(tauri::Manager::get_webview_window(app.handle(), &label).is_some());

        assert!(view_window_config(base.clone(), label.clone(), "nope", WORKSPACE, None).is_err());
        assert!(
            view_window_config(base.clone(), "bad label!".into(), HOST, WORKSPACE, None).is_err()
        );
        let thread = "ab".repeat(16);
        let with = view_window_config(base.clone(), label.clone(), HOST, WORKSPACE, Some(&thread));
        assert!(
            matches!(with.unwrap().url, tauri::WebviewUrl::App(p) if p.to_string_lossy().ends_with(&format!("&thread={thread}")))
        );
        assert!(view_window_config(base, label, HOST, WORKSPACE, Some("a&b=1")).is_err());
    }

    #[test]
    fn remote_view_event_targets_match_only_generated_window_labels() {
        assert!(is_remote_view_window_label(
            "remoteview0123456789abcdef0123456789abcdef"
        ));
        assert!(!is_remote_view_window_label(
            "remoteview0123456789ABCDEF0123456789ABCDEF"
        ));
        assert!(!is_remote_view_window_label(
            "remoteview0123456789abcdef0123456789abcde"
        ));
        assert!(!is_remote_view_window_label(
            "browser-remoteview0123456789abcdef0123456789abcdef"
        ));
    }

    #[test]
    fn remote_view_navigation_stays_on_its_first_party_entry_origin() {
        let source = tauri::Url::parse("http://127.0.0.1:1420/index.html").unwrap();
        let origin = FirstPartyWebviewOrigin::from_url(&source).unwrap();

        assert!(origin.allows(
            &tauri::Url::parse("http://127.0.0.1:1420/index.html?host=host&workspace=workspace")
                .unwrap()
        ));
        assert!(origin.allows(&tauri::Url::parse("http://127.0.0.1:1420/").unwrap()));
        assert!(!origin.allows(&tauri::Url::parse("http://127.0.0.1:1421/index.html").unwrap()));
        assert!(!origin.allows(&tauri::Url::parse("http://localhost:1420/index.html").unwrap()));
        assert!(
            !origin.allows(&tauri::Url::parse("http://user@127.0.0.1:1420/index.html").unwrap())
        );
        assert!(!origin.allows(&tauri::Url::parse("http://127.0.0.1:1420/plugin/content").unwrap()));
    }

    #[test]
    fn remote_view_navigation_accepts_platform_application_urls() {
        for source in [
            "tauri://localhost",
            "tauri://localhost/index.html",
            "http://tauri.localhost/index.html",
        ] {
            let source = tauri::Url::parse(source).unwrap();
            let origin = FirstPartyWebviewOrigin::from_url(&source).unwrap();

            assert!(origin.allows(&source));
        }
    }
}
