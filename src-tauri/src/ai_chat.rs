//! Chat AI v2: provider registry, thread storage, API streaming and system-CLI chat.
//! Data lives in `app_data/ai-chat/`; API keys live only in the system key store.
//! The send engine lives in `lomi_chat::engine`; this module adapts it to Tauri.
mod commands;

use lomi_chat::{attachments, cli, engine, http, settings, store};

pub(crate) use commands::*;

use engine::{Engine, Hooks, Inner};
use std::sync::{Arc, OnceLock};
use tauri::{AppHandle, Emitter, EventTarget, Manager};

/// Paths the user dropped onto the main window, recorded natively. The webview
/// may import only these, never arbitrary strings (Audit 2026-12: D3-9).
static DROPPED: std::sync::Mutex<Vec<std::path::PathBuf>> = std::sync::Mutex::new(Vec::new());

pub(crate) fn record_drop(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != "main" {
        return;
    }
    if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
        if let Ok(mut dropped) = DROPPED.lock() {
            dropped.extend(paths.iter().cloned());
            let excess = dropped.len().saturating_sub(256);
            dropped.drain(..excess);
        }
    }
}

/// Consumes each path only if it was dropped by the user; refuses the whole request otherwise.
fn take_dropped(paths: &[std::path::PathBuf]) -> Result<(), String> {
    let mut dropped = DROPPED.lock().map_err(|_| "Drop state is unavailable.")?;
    if !paths.iter().all(|path| dropped.contains(path)) {
        return Err("Only files dropped onto the window can be attached this way.".into());
    }
    dropped.retain(|path| !paths.contains(path));
    Ok(())
}

#[derive(Clone, Default)]
pub(crate) struct AiChat {
    engine: Arc<OnceLock<Engine>>,
}

impl AiChat {
    /// The shared engine, created on first use with the app data directory.
    pub(crate) fn engine(&self, app: &AppHandle) -> Result<&Engine, String> {
        if let Some(engine) = self.engine.get() {
            return Ok(engine);
        }
        let root = app
            .path()
            .app_data_dir()
            .map_err(|_| "Chat storage is unavailable.")?
            .join("ai-chat");
        let (keys, changed, status) = (app.clone(), app.clone(), app.clone());
        Ok(self.engine.get_or_init(|| {
            // Restricted: read-only CLI chats drop user/project config (hooks, MCP)
            // that would otherwise run code from an untrusted repo (Audit 2026-12: D3-2).
            let engine = Engine::restricted(
                root,
                Hooks {
                    api_key: Box::new(move |id| read_key(&keys, id)),
                    threads_changed: Box::new(move |revision, id| {
                        emit_changed(&changed, "threads", revision, Some(id))
                    }),
                    resolve_cli: Box::new(lomi_chat::cli_bin::resolve),
                },
            );
            engine.on_status(move |thread_id, state| {
                let _ = status.emit_to(
                    EventTarget::webview("main"),
                    "ai-thread-status",
                    serde_json::json!({"threadId": thread_id, "state": state}),
                );
            });
            engine
        }))
    }

    /// Runs `f` against the opened storage. Blocking: call from `spawn_blocking`.
    pub(crate) fn with<T>(
        &self,
        app: &AppHandle,
        f: impl FnOnce(&mut Inner) -> Result<T, String>,
    ) -> Result<T, String> {
        self.engine(app)?.with(f)
    }

    /// Kills every running CLI group; the app is exiting and tasks will not be dropped.
    pub(crate) fn kill_cli_groups(&self) {
        if let Some(engine) = self.engine.get() {
            engine.kill_cli_groups();
        }
    }
}

/// Notifies the main webview. `revision` is the settings revision for the
/// "settings" scope and the thread revision (0 when deleted) for "threads".
fn emit_changed(app: &AppHandle, scope: &str, revision: u64, thread_id: Option<&str>) {
    let _ = app.emit_to(
        EventTarget::webview("main"),
        "ai-chat-changed",
        serde_json::json!({"scope": scope, "revision": revision, "threadId": thread_id}),
    );
}

#[cfg(test)]
mod drop_tests {
    use super::*;

    #[test]
    fn only_dropped_paths_can_be_imported() {
        let dropped = std::path::PathBuf::from("/tmp/lomi-drop-test/a.txt");
        DROPPED.lock().unwrap().push(dropped.clone());
        assert!(take_dropped(&[std::path::PathBuf::from("/etc/passwd")]).is_err());
        assert!(take_dropped(std::slice::from_ref(&dropped)).is_ok());
        assert!(take_dropped(&[dropped]).is_err(), "a drop is single use");
    }
}
