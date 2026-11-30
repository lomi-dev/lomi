#[cfg(target_os = "macos")]
use security_framework::os::macos::keychain::SecKeychain;

pub(crate) use lomi_cli_usage::keychain::{entry, get_password, CURSOR_ACCOUNT, CURSOR_SERVICE};

const CURSOR_AUTHORIZATION_ARG: &str = "--authorize-cursor-usage-keychain";

fn authorization_arguments(args: &[std::ffi::OsString]) -> Option<bool> {
    (args
        .first()
        .is_some_and(|arg| arg == CURSOR_AUTHORIZATION_ARG))
    .then_some(args.len() == 1)
}

// This entry point must run before any application service disables interaction.
// Only the fixed Cursor item is read; no secret is returned to the parent.
pub(crate) fn cursor_authorization_entry() -> Option<i32> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let valid = authorization_arguments(&args)?;
    if !valid {
        return Some(2);
    }
    #[cfg(target_os = "macos")]
    {
        if lomi_cli_usage::keychain::keychain_ui_disabled()
            || !matches!(SecKeychain::user_interaction_allowed(), Ok(true))
        {
            return Some(1);
        }
        if !start_authorization_watchdog() {
            return Some(1);
        }
        Some(
            match security_framework::os::macos::passwords::find_generic_password(
                None,
                CURSOR_SERVICE,
                CURSOR_ACCOUNT,
            ) {
                // Security owns this buffer and frees it on drop. Never copy it into
                // a String, IPC response, log, or process argument.
                Ok((password, item)) => {
                    drop(password);
                    drop(item);
                    0
                }
                Err(_) => 1,
            },
        )
    }
    #[cfg(not(target_os = "macos"))]
    Some(1)
}

#[cfg(target_os = "macos")]
fn authorization_child_should_exit(
    parent: libc::pid_t,
    current_parent: libc::pid_t,
    elapsed: std::time::Duration,
) -> bool {
    parent <= 1 || current_parent != parent || elapsed >= std::time::Duration::from_secs(120)
}

#[cfg(target_os = "macos")]
fn start_authorization_watchdog() -> bool {
    // Parent process::exit bypasses Rust destructors, including kill_on_drop.
    // Bound the dialog in the helper even when the GUI exits abruptly.
    let parent = unsafe { libc::getppid() };
    if parent <= 1 {
        return false;
    }
    std::thread::Builder::new()
        .name("lomi-keychain-lifetime".into())
        .spawn(move || {
            let started = std::time::Instant::now();
            loop {
                if authorization_child_should_exit(
                    parent,
                    unsafe { libc::getppid() },
                    started.elapsed(),
                ) {
                    std::process::exit(1);
                }
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
        })
        .is_ok()
}

#[cfg(target_os = "macos")]
pub(crate) async fn authorize_cursor() -> Result<bool, &'static str> {
    let executable =
        std::env::current_exe().map_err(|_| "Cannot locate Lomi to request Keychain access.")?;
    let child = tokio::process::Command::new(executable)
        .arg(CURSOR_AUTHORIZATION_ARG)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "Cannot start the Keychain access request. Try again.")?;
    wait_for_authorization_child(child, std::time::Duration::from_secs(120)).await
}

#[cfg(target_os = "macos")]
async fn wait_for_authorization_child(
    mut child: tokio::process::Child,
    timeout: std::time::Duration,
) -> Result<bool, &'static str> {
    match tokio::time::timeout(timeout, child.wait()).await {
        Ok(Ok(status)) => Ok(status.success()),
        Ok(Err(_)) => Err("The Keychain access request could not finish. Try again."),
        Err(_) => {
            let _ = child.kill().await;
            Err("The Keychain access request timed out. Try again.")
        }
    }
}
