use super::{directory, inside, main_window};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};
use tauri::{Manager, Window};
use tauri_plugin_opener::OpenerExt;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Operation {
    NewFile {
        name: String,
    },
    NewFolder {
        name: String,
    },
    Rename {
        name: String,
    },
    Copy {
        #[serde(rename = "sourceRoot")]
        source_root: String,
        source: String,
    },
    Move {
        #[serde(rename = "sourceRoot")]
        source_root: String,
        source: String,
    },
    Duplicate,
    Trash,
    Delete,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub old_path: Option<String>,
    pub new_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

pub(crate) fn validate_relative(relative: &str) -> Result<(), String> {
    if Path::new(relative).components().any(|part| {
        !matches!(part, Component::Normal(_) | Component::CurDir)
            || part
                .as_os_str()
                .as_encoded_bytes()
                .eq_ignore_ascii_case(b".git")
    }) {
        return Err("The path must stay inside the project and outside .git.".into());
    }
    Ok(())
}

// Resolve the parent, retaining the leaf so rename/delete operate on a symlink itself.
pub(crate) fn entry_path(root: &str, relative: &str) -> Result<PathBuf, String> {
    validate_relative(relative)?;
    if relative.is_empty() {
        return directory(root);
    }
    let relative = Path::new(relative);
    let parent = relative
        .parent()
        .and_then(Path::to_str)
        .ok_or("Invalid parent path.")?;
    let leaf = relative.file_name().ok_or("Choose a file or folder.")?;
    let path = inside(root, parent)?.join(leaf);
    fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
    Ok(path)
}

#[tauri::command]
pub async fn resolve_project_entry(
    window: Window,
    root: String,
    relative: String,
) -> Result<String, String> {
    main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        entry_path(&root, &relative).map(|path| path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn file_operation(
    window: Window,
    webview: tauri::Webview,
    app: tauri::AppHandle,
    root: String,
    relative: String,
    operation: Operation,
    expected_path: Option<String>,
) -> Result<FileChange, String> {
    main_window(&window)?;
    crate::shared_host::trusted_full_window(&window, &webview)?;
    let deadline = std::time::Instant::now()
        .checked_add(std::time::Duration::from_secs(120))
        .ok_or("File operation deadline is unavailable.")?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<super::editor::EditorFiles>();
        let _lock = state
            .writes
            .lock()
            .map_err(|_| "File writes are unavailable.")?;
        if crate::desktop_runtime::shared_host_enabled() {
            crate::desktop_file_effects::file_operation(
                &app,
                &window,
                &webview,
                &root,
                &relative,
                operation,
                expected_path,
                deadline,
            )
        } else {
            crate::desktop_file_effects::file_operation_local(
                &app,
                &root,
                &relative,
                operation,
                expected_path,
                deadline,
            )
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Files the OS would run rather than show (Audit 2026-12: D2-9).
fn launches_code(path: &Path) -> bool {
    #[cfg(unix)]
    if std::fs::metadata(path).is_ok_and(|meta| {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }) {
        return true;
    }
    path.extension().is_some_and(|extension| {
        let extension = extension.to_string_lossy().to_lowercase();
        [
            "app", "command", "workflow", "scpt", "terminal", "sh", "bash", "zsh", "fish", "exe",
            "com", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "msi", "msc",
            "lnk", "scr", "reg", "hta", "jar", "desktop", "appimage", "pkg", "dmg", "run",
        ]
        .contains(&extension.as_str())
    })
}

#[tauri::command]
pub async fn open_project_item(
    window: Window,
    root: String,
    relative: String,
    reveal: bool,
) -> Result<(), String> {
    main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = inside(&root, &relative)?;
        if !reveal && launches_code(&path) {
            return Err(
                "Programs and scripts are not opened from the explorer. Reveal the item instead."
                    .into(),
            );
        }
        if reveal {
            window.opener().reveal_item_in_dir(path)
        } else {
            window
                .opener()
                .open_path(path.to_string_lossy(), None::<&str>)
        }
        .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn git_pull(
    window: Window,
    webview: tauri::Webview,
    app: tauri::AppHandle,
    root: String,
    rebase: bool,
) -> Result<(), String> {
    main_window(&window)?;
    crate::shared_host::trusted_full_window(&window, &webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<super::editor::EditorFiles>();
        // Hold the editor write lock through pull to serialize worktree mutations.
        let _lock = state
            .writes
            .lock()
            .map_err(|_| "File writes are unavailable.")?;
        if crate::desktop_runtime::shared_host_enabled() {
            let host = app.state::<super::super::shared_host::SharedHost>();
            crate::native_git_effects::pull(&app, host.inner(), &root, rebase)
        } else {
            crate::desktop_runtime::ensure_local_git_write_safe(&app, &root)?;
            crate::git::local::pull(&root, rebase)
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn git_action(
    window: Window,
    webview: tauri::Webview,
    app: tauri::AppHandle,
    root: String,
    action: crate::git::manage::Action,
) -> Result<(), String> {
    main_window(&window)?;
    crate::shared_host::trusted_full_window(&window, &webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<super::editor::EditorFiles>();
        let _lock = action
            .touches_worktree()
            .then(|| state.writes.lock())
            .transpose()
            .map_err(|_| "File writes are unavailable.")?;
        if crate::desktop_runtime::shared_host_enabled() {
            return Err("This Git action is not available in this build.".into());
        }
        crate::desktop_runtime::ensure_local_git_write_safe(&app, &root)?;
        crate::git::manage::act(&root, action)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn git_discard(
    window: Window,
    webview: tauri::Webview,
    app: tauri::AppHandle,
    root: String,
    change: crate::git::Change,
) -> Result<FileChange, String> {
    main_window(&window)?;
    crate::shared_host::trusted_full_window(&window, &webview)?;
    let deadline = std::time::Instant::now()
        .checked_add(std::time::Duration::from_secs(120))
        .ok_or("Git operation deadline is unavailable.")?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<super::editor::EditorFiles>();
        let _lock = state
            .writes
            .lock()
            .map_err(|_| "File writes are unavailable.")?;
        if crate::desktop_runtime::shared_host_enabled() {
            crate::desktop_file_effects::git_discard(
                &app,
                &window,
                &webview,
                &root,
                change.into(),
                deadline,
            )
        } else {
            crate::desktop_runtime::ensure_local_git_write_safe(&app, &root)?;
            crate::git::local::discard(&root, &change)?;
            Ok(FileChange {
                old_path: None,
                new_path: None,
                warning: None,
            })
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn ignore_project_item(
    window: Window,
    webview: tauri::Webview,
    app: tauri::AppHandle,
    root: String,
    relative: String,
    local: bool,
) -> Result<FileChange, String> {
    main_window(&window)?;
    crate::shared_host::trusted_full_window(&window, &webview)?;
    let deadline = std::time::Instant::now()
        .checked_add(std::time::Duration::from_secs(120))
        .ok_or("Git operation deadline is unavailable.")?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<super::editor::EditorFiles>();
        let _lock = state
            .writes
            .lock()
            .map_err(|_| "File writes are unavailable.")?;
        if crate::desktop_runtime::shared_host_enabled() {
            crate::desktop_file_effects::git_ignore(
                &app, &window, &webview, &root, &relative, local, deadline,
            )
        } else {
            crate::desktop_runtime::ensure_local_git_write_safe(&app, &root)?;
            crate::git::local::ignore(&root, &relative, local)?;
            Ok(FileChange {
                old_path: None,
                new_path: None,
                warning: None,
            })
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod launch_tests {
    use super::launches_code;
    use std::path::Path;

    #[test]
    fn scripts_and_bundles_are_not_opened() {
        for name in ["x.command", "x.APP", "x.sh", "x.exe", "x.lnk"] {
            assert!(launches_code(Path::new(name)), "{name}");
        }
        assert!(!launches_code(Path::new("notes.md")));
    }
}
