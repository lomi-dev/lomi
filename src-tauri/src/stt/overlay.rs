//! Floating voice bar shown while dictation or transcription runs and the main
//! Lomi window is inactive.
//!
//! A dedicated transparent, click-through, non-activating webview window
//! renders the waveform so it floats over other apps and fullscreen spaces
//! without stealing focus.

use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, EventTarget, Manager, PhysicalPosition, WebviewWindow, Window};

pub const LABEL: &str = "stt-overlay";
const TITLE: &str = "Lomi Voice Bar";
pub const READY_EVENT: &str = "stt-overlay-ready";
const STATE_EVENT: &str = "stt-overlay-state";
const LEVEL_EVENT: &str = "stt-overlay-level";
const PREVIEW_EVENT: &str = "stt-overlay-preview";

/// Padding from each window edge to the bar, so the bar's shadow never clips.
const OUTER_PAD: f64 = 24.0;
/// Logical window size for horizontal positions (Top / Bottom).
const HORIZ_WINDOW_W: f64 = 460.0;
const HORIZ_WINDOW_H: f64 = 208.0;
/// Logical window size for vertical positions (Left / Right).
const VERT_WINDOW_W: f64 = 416.0;
const VERT_WINDOW_H: f64 = 220.0;
/// 5% of monitor height from the chosen screen edge.
const EDGE_MARGIN_RATIO: f64 = 0.05;
/// Minimum inset from the usable work area so the bar clears menu bars and docks.
const WORK_AREA_INSET: f64 = 8.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Position {
    #[default]
    Top,
    Bottom,
    Left,
    Right,
}

impl Position {
    pub fn is_vertical(self) -> bool {
        matches!(self, Self::Left | Self::Right)
    }

    pub fn window_size(self) -> (f64, f64) {
        if self.is_vertical() {
            (VERT_WINDOW_W, VERT_WINDOW_H)
        } else {
            (HORIZ_WINDOW_W, HORIZ_WINDOW_H)
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    #[default]
    Idle,
    Starting,
    Recording,
    Transcribing,
}

/// Live speech preview text forwarded to the overlay webview.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub text: String,
    pub tentative: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    phase: Phase,
    position: Position,
    visible: bool,
    started_at_ms: u64,
    preview: Option<Preview>,
}

struct State {
    enabled: bool,
    position: Position,
    phase: Phase,
    started_at_ms: u64,
    main_active: bool,
    visible: bool,
    preview: Option<Preview>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            enabled: true,
            position: Position::Top,
            phase: Phase::Idle,
            started_at_ms: 0,
            main_active: true,
            visible: false,
            preview: None,
        }
    }
}

impl State {
    fn should_show(&self) -> bool {
        self.enabled && self.phase != Phase::Idle && !self.main_active
    }

    fn snapshot(&self) -> Snapshot {
        Snapshot {
            phase: self.phase,
            position: self.position,
            visible: self.visible,
            started_at_ms: self.started_at_ms,
            preview: self.preview.clone(),
        }
    }
}

#[derive(Default)]
pub struct Overlay(Mutex<State>);

impl Overlay {
    pub fn configure(&self, app: &AppHandle, enabled: bool, position: Position) {
        let snapshot = {
            let Ok(mut state) = self.0.lock() else {
                return;
            };
            state.enabled = enabled;
            state.position = position;
            state.snapshot()
        };
        emit_snapshot(app, snapshot);
        reconcile(app);
    }

    pub fn set_phase(&self, app: &AppHandle, phase: Phase) {
        let (snapshot, started) = {
            let Ok(mut state) = self.0.lock() else {
                return;
            };
            let started = state.phase == Phase::Idle && phase != Phase::Idle;
            state.phase = phase;
            state.started_at_ms = if phase == Phase::Recording {
                now_ms()
            } else {
                0
            };
            // Keep preview during Transcribing so the bubble does not flicker.
            if matches!(phase, Phase::Idle | Phase::Starting) {
                state.preview = None;
            }
            (state.snapshot(), started)
        };
        #[cfg(windows)]
        if started {
            watch_foreground(app);
        }
        #[cfg(target_os = "macos")]
        if started {
            follow_active_screen(app);
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        let _ = started;
        emit_snapshot(app, snapshot);
        reconcile(app);
    }

    /// Sets the live speech preview; silently ignored outside Recording / Transcribing.
    /// Preview text is never logged.
    pub fn set_preview(&self, app: &AppHandle, text: String, tentative: String) {
        let (visible, preview) = {
            let Ok(mut state) = self.0.lock() else {
                return;
            };
            if !matches!(state.phase, Phase::Recording | Phase::Transcribing) {
                return;
            }
            state.preview = if text.is_empty() && tentative.is_empty() {
                None
            } else {
                Some(Preview { text, tentative })
            };
            (state.visible, state.preview.clone())
        };
        if visible {
            let _ = app.emit_to(EventTarget::webview(LABEL), PREVIEW_EVENT, preview);
        }
    }

    /// Forwards live input levels only while the overlay is visibly recording.
    pub fn emit_level(&self, app: &AppHandle, value: f32) {
        let send = self
            .0
            .lock()
            .is_ok_and(|state| state.visible && state.phase == Phase::Recording);
        if send {
            let _ = app.emit_to(EventTarget::webview(LABEL), LEVEL_EVENT, value);
        }
    }

    /// Sends the current state when the overlay webview finishes loading.
    pub fn sync_webview(&self, app: &AppHandle) {
        let Ok(state) = self.0.lock() else {
            return;
        };
        emit_snapshot(app, state.snapshot());
    }

    pub fn window_event(&self, window: &Window, event: &tauri::WindowEvent) {
        if window.label() != "main" {
            return;
        }
        let next_active = match event {
            tauri::WindowEvent::Focused(focused) => Some(
                main_has_focus(window, *focused)
                    && window.is_visible().unwrap_or(false)
                    && !window.is_minimized().unwrap_or(false),
            ),
            tauri::WindowEvent::Resized(_) => {
                if window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(false) {
                    Some(false)
                } else {
                    None
                }
            }
            tauri::WindowEvent::Moved(_) => {
                if window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(false) {
                    Some(false)
                } else {
                    if self.0.lock().is_ok_and(|state| state.visible) {
                        reconcile(window.app_handle());
                    }
                    None
                }
            }
            tauri::WindowEvent::CloseRequested { .. } => Some(false),
            tauri::WindowEvent::Destroyed => {
                self.close(window.app_handle());
                return;
            }
            _ => None,
        };
        if let Some(active) = next_active {
            let changed = self.0.lock().is_ok_and(|mut state| {
                if state.main_active == active {
                    false
                } else {
                    state.main_active = active;
                    true
                }
            });
            if changed {
                reconcile(window.app_handle());
            }
        }
    }

    pub fn set_main_active(&self, app: &AppHandle, active: bool) {
        let changed = self.0.lock().is_ok_and(|mut state| {
            if state.main_active == active {
                false
            } else {
                state.main_active = active;
                true
            }
        });
        if changed {
            reconcile(app);
        }
    }

    pub fn close(&self, app: &AppHandle) {
        if let Ok(mut state) = self.0.lock() {
            state.phase = Phase::Idle;
            state.started_at_ms = 0;
            state.visible = false;
            state.preview = None;
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(window) = handle.get_webview_window(LABEL) {
                let _ = window.destroy();
            }
        });
    }
}

/// Resets the overlay back to idle even when a session thread exits early.
pub struct PhaseGuard<'a> {
    app: &'a AppHandle,
}

impl<'a> PhaseGuard<'a> {
    pub fn start(app: &'a AppHandle, phase: Phase) -> Self {
        app.state::<Overlay>().set_phase(app, phase);
        Self { app }
    }
}

impl Drop for PhaseGuard<'_> {
    fn drop(&mut self) {
        self.app.state::<Overlay>().set_phase(self.app, Phase::Idle);
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

/// Whether `main` is the user's active window. On Windows keyboard focus lives
/// in the WebView2 child HWND, so tao reports the top-level window unfocused
/// while the user types in it; the foreground window is authoritative there.
#[cfg(windows)]
fn main_has_focus(main: &Window, _reported: bool) -> bool {
    main.hwnd().is_ok_and(|hwnd| foreground_is(hwnd.0 as isize))
}

#[cfg(not(windows))]
fn main_has_focus(_main: &Window, reported: bool) -> bool {
    reported
}

#[cfg(windows)]
fn foreground_is(main: isize) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetAncestor, GetForegroundWindow, GA_ROOTOWNER,
    };

    // SAFETY: both calls only read window handles; a stale handle yields null.
    unsafe {
        let foreground = GetForegroundWindow();
        !foreground.is_null() && GetAncestor(foreground, GA_ROOTOWNER) as isize == main
    }
}

/// Returning to Lomi on Windows often sends no focus event (focus goes straight
/// to the WebView2 child), so poll the foreground window while a session runs.
#[cfg(windows)]
fn watch_foreground(app: &AppHandle) {
    let app = app.clone();
    let _ =
        std::thread::Builder::new()
            .name("stt-overlay-focus".into())
            .spawn(move || {
                let Some(main) = app.get_window("main").and_then(|m| m.hwnd().ok()) else {
                    return;
                };
                let main = main.0 as isize;
                let overlay = app.state::<Overlay>();
                loop {
                    std::thread::sleep(std::time::Duration::from_millis(150));
                    let Some(current) = overlay.0.lock().ok().and_then(|state| {
                        (state.phase != Phase::Idle).then_some(state.main_active)
                    }) else {
                        return;
                    };
                    let active = foreground_is(main);
                    if active != current {
                        overlay.set_main_active(&app, active);
                    }
                }
            });
}

fn emit_snapshot(app: &AppHandle, snapshot: Snapshot) {
    if app.get_webview_window(LABEL).is_some() {
        let _ = app.emit_to(EventTarget::webview(LABEL), STATE_EVENT, snapshot);
    }
}

fn reconcile(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || reconcile_main(&handle));
}

fn reconcile_main(app: &AppHandle) {
    let overlay = app.state::<Overlay>();
    let (should_show, warm_window, position) = {
        let Ok(mut state) = overlay.0.lock() else {
            return;
        };
        // Cross-check minimized/hidden state on the main thread in case the OS
        // hid or minimized the window without delivering a focus event.
        if let Some(main) = app.get_window("main") {
            let active = main.is_visible().unwrap_or(false)
                && !main.is_minimized().unwrap_or(false)
                && main_has_focus(&main, main.is_focused().unwrap_or(false));
            // Elsewhere focus events are reliable and this only catches a missed
            // deactivation; Windows has no reliable focus events (main_has_focus).
            if !active || cfg!(windows) {
                state.main_active = active;
            }
        }
        let show = state.should_show();
        let warm = state.enabled && state.phase != Phase::Idle;
        (show, warm, state.position)
    };

    if should_show {
        let Some(window) = ensure_window(app, position) else {
            return;
        };
        position_window(app, &window, position);
        show_non_activating(&window);
        let snapshot = {
            let Ok(mut state) = overlay.0.lock() else {
                return;
            };
            state.visible = true;
            state.snapshot()
        };
        emit_snapshot(app, snapshot);
    } else {
        let snapshot = {
            let Ok(mut state) = overlay.0.lock() else {
                return;
            };
            state.visible = false;
            state.snapshot()
        };
        if let Some(window) = app.get_webview_window(LABEL) {
            emit_snapshot(app, snapshot);
            hide_overlay(&window);
        } else if warm_window {
            // Pre-create hidden so switching away has no webview startup delay.
            if let Some(window) = ensure_window(app, position) {
                position_window(app, &window, position);
            }
        }
    }
}

fn ensure_window(app: &AppHandle, position: Position) -> Option<WebviewWindow> {
    if let Some(existing) = app.get_webview_window(LABEL) {
        return Some(existing);
    }
    let (w, h) = position.window_size();
    // Only a non-activating panel is drawn over another app's fullscreen
    // Space; tao creates it as one from the start (see vendor/tao).
    #[cfg(target_os = "macos")]
    tao::platform::macos::register_nonactivating_panel_title(TITLE);
    let window =
        tauri::WebviewWindowBuilder::new(app, LABEL, tauri::WebviewUrl::App("index.html".into()))
            .title(TITLE)
            .inner_size(w, h)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .visible(false)
            .focused(false)
            .focusable(false)
            .on_navigation(crate::browser::app_navigation_allowed)
            .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
            .build()
            .ok()?;
    // Click-through is applied in show_non_activating: tao on Linux panics when
    // the input shape is set on a hidden, unrealized GTK window.
    configure_platform(&window);
    Some(window)
}

/// The screen the bar belongs on: on macOS the one holding the frontmost
/// app's window, elsewhere (or when that is unknown) Lomi's main window's.
fn target_monitor(app: &AppHandle, window: &WebviewWindow) -> Option<tauri::Monitor> {
    #[cfg(target_os = "macos")]
    if let Some(monitor) =
        macos::active_window_center().and_then(|(x, y)| app.monitor_from_point(x, y).ok().flatten())
    {
        return Some(monitor);
    }
    app.get_window("main")
        .and_then(|main| main.current_monitor().ok().flatten())
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
}

fn position_window(app: &AppHandle, window: &WebviewWindow, position: Position) {
    let monitor = target_monitor(app, window);
    let Some(monitor) = monitor else {
        return;
    };
    let pos = monitor.position();
    let size = monitor.size();
    let work = monitor.work_area();
    let scale = monitor.scale_factor();

    // AppKit converts physical values with the scale of the screen the window
    // is on now, not the target's, so a move between a 2x and a 1x screen
    // landed off-target at half size. Points are the same on every screen.
    #[cfg(target_os = "macos")]
    {
        let scale = if scale.is_finite() && scale > 0.0 {
            scale
        } else {
            1.0
        };
        let points = |value: i32| (value as f64 / scale).round() as i32;
        let (logical_w, logical_h) = position.window_size();
        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
            logical_w, logical_h,
        )));
        let (x, y) = place(
            (points(pos.x), points(pos.y)),
            (
                points(size.width as i32) as u32,
                points(size.height as i32) as u32,
            ),
            (points(work.position.x), points(work.position.y)),
            (
                points(work.size.width as i32) as u32,
                points(work.size.height as i32) as u32,
            ),
            1.0,
            position,
        );
        let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(
            x as f64, y as f64,
        )));
        return;
    }

    // Resize if the position variant (and therefore window dimensions) changed.
    #[allow(unreachable_code)]
    let (logical_w, logical_h) = position.window_size();
    let target_size = tauri::PhysicalSize::new(
        (logical_w * scale).round() as u32,
        (logical_h * scale).round() as u32,
    );
    if window.inner_size().ok() != Some(target_size) {
        let _ = window.set_size(tauri::Size::Physical(target_size));
    }

    #[cfg(target_os = "linux")]
    if layer_shell::active() {
        // The compositor centers a layer surface along its anchored edge and
        // keeps it clear of other layers' exclusive zones (bars, docks).
        let scale = if scale.is_finite() && scale > 0.0 {
            scale
        } else {
            1.0
        };
        let margin = (size.height as f64 / scale * EDGE_MARGIN_RATIO - OUTER_PAD).max(0.0);
        if let Ok(gtk_window) = window.gtk_window() {
            layer_shell::place(&gtk_window, position, margin.round() as i32);
        }
        return;
    }

    let (x, y) = place(
        (pos.x, pos.y),
        (size.width, size.height),
        (work.position.x, work.position.y),
        (work.size.width, work.size.height),
        scale,
        position,
    );
    let _ = window.set_position(tauri::Position::Physical(PhysicalPosition::new(x, y)));
}

/// Computes the physical top-left window position so the bar sits at
/// `EDGE_MARGIN_RATIO` (5 % of monitor height) from the selected edge, with
/// `OUTER_PAD` between the bar and the nearest window border, while remaining
/// clear of the monitor's usable work area (menu bar, dock, taskbar).
fn place(
    mon_pos: (i32, i32),
    mon_size: (u32, u32),
    work_pos: (i32, i32),
    work_size: (u32, u32),
    scale: f64,
    position: Position,
) -> (i32, i32) {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let mon_x = mon_pos.0;
    let mon_y = mon_pos.1;
    let mon_w = mon_size.0 as i32;
    let mon_h = mon_size.1 as i32;
    let work_x = work_pos.0;
    let work_y = work_pos.1;
    let work_right = work_x + work_size.0 as i32;
    let work_bottom = work_y + work_size.1 as i32;

    let (logical_w, logical_h) = position.window_size();
    let win_w = (logical_w * scale).round() as i32;
    let win_h = (logical_h * scale).round() as i32;
    let pad = (OUTER_PAD * scale).round() as i32;
    let margin = (mon_h as f64 * EDGE_MARGIN_RATIO).round() as i32;
    let inset = (WORK_AREA_INSET * scale).round() as i32;

    let center_x = mon_x + (mon_w - win_w) / 2;
    let center_y = mon_y + (mon_h - win_h) / 2;

    let (x, y) = match position {
        Position::Top => {
            // Bar's top edge at 5 % margin; bubble expands downward inside the window.
            let bar_top = (mon_y + margin).max(work_y + inset);
            (center_x, bar_top - pad)
        }
        Position::Bottom => {
            // Bar's bottom edge at 5 % margin; bubble expands upward inside the window.
            let bar_bottom = (mon_y + mon_h - margin).min(work_bottom - inset);
            (center_x, bar_bottom + pad - win_h)
        }
        Position::Left => {
            // Bar's left edge at 5 % margin; bubble expands rightward inside the window.
            let bar_left = (mon_x + margin).max(work_x + inset);
            (bar_left - pad, center_y)
        }
        Position::Right => {
            // Bar's right edge at 5 % margin; bubble expands leftward inside the window.
            let bar_right = (mon_x + mon_w - margin).min(work_right - inset);
            (bar_right + pad - win_w, center_y)
        }
    };

    let min_x = mon_x;
    let max_x = (mon_x + mon_w - win_w).max(min_x);
    let min_y = mon_y;
    let max_y = (mon_y + mon_h - win_h).max(min_y);
    (x.clamp(min_x, max_x), y.clamp(min_y, max_y))
}

/// While a session runs, move the bar to whichever screen the active window
/// is on (checked every 250 ms on the main thread).
#[cfg(target_os = "macos")]
fn follow_active_screen(app: &AppHandle) {
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("stt-overlay-screen".into())
        .spawn(move || {
            let last = std::sync::Arc::new(Mutex::new(None::<PhysicalPosition<i32>>));
            loop {
                std::thread::sleep(std::time::Duration::from_millis(250));
                let running = app
                    .state::<Overlay>()
                    .0
                    .lock()
                    .is_ok_and(|state| state.phase != Phase::Idle);
                if !running {
                    return;
                }
                let handle = app.clone();
                let last = last.clone();
                let _ = app.run_on_main_thread(move || {
                    let overlay = handle.state::<Overlay>();
                    let (visible, position) = match overlay.0.lock() {
                        Ok(state) => (state.visible, state.position),
                        Err(_) => return,
                    };
                    let Some(window) = handle.get_webview_window(LABEL) else {
                        return;
                    };
                    let screen = target_monitor(&handle, &window).map(|m| *m.position());
                    let Ok(mut last) = last.lock() else {
                        return;
                    };
                    if visible && screen.is_some() && *last != screen {
                        position_window(&handle, &window, position);
                    }
                    *last = screen;
                });
            }
        });
}

#[cfg(target_os = "macos")]
mod macos {
    use objc2_app_kit::NSWorkspace;
    use objc2_core_foundation::{CFArray, CFDictionary, CFNumber, CFRetained};
    use objc2_core_graphics::{
        kCGNullWindowID, kCGWindowAlpha, kCGWindowBounds, kCGWindowLayer, kCGWindowOwnerPID,
        CGRectMakeWithDictionaryRepresentation, CGWindowListCopyWindowInfo, CGWindowListOption,
    };

    /// Centre, in global display points, of the frontmost app's topmost
    /// normal window. Needs no Screen Recording permission (bounds only).
    pub(super) fn active_window_center() -> Option<(f64, f64)> {
        let pid = NSWorkspace::sharedWorkspace()
            .frontmostApplication()?
            .processIdentifier();
        let list: CFRetained<CFArray> = CGWindowListCopyWindowInfo(
            CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements,
            kCGNullWindowID,
        )?;
        let number = |dict: &CFDictionary, key: *const std::ffi::c_void| {
            let value = unsafe { dict.value(key) };
            (!value.is_null())
                .then(|| unsafe { &*(value as *const CFNumber) })
                .and_then(|number| number.as_i64())
        };
        for index in 0..list.count() {
            let dict = unsafe { &*(list.value_at_index(index) as *const CFDictionary) };
            let (owner, layer) = unsafe {
                (
                    number(dict, (kCGWindowOwnerPID as *const _) as *const _),
                    number(dict, (kCGWindowLayer as *const _) as *const _),
                )
            };
            // Skip invisible helpers (titlebar overlays report alpha 0).
            let alpha = unsafe { dict.value((kCGWindowAlpha as *const _) as *const _) };
            let visible = !alpha.is_null()
                && unsafe { &*(alpha as *const CFNumber) }
                    .as_f64()
                    .is_some_and(|alpha| alpha > 0.0);
            if owner != Some(pid as i64) || layer != Some(0) || !visible {
                continue;
            }
            let bounds = unsafe { dict.value((kCGWindowBounds as *const _) as *const _) };
            if bounds.is_null() {
                continue;
            }
            let mut rect = objc2_core_foundation::CGRect::default();
            let ok = unsafe {
                CGRectMakeWithDictionaryRepresentation(
                    Some(&*(bounds as *const CFDictionary)),
                    &mut rect,
                )
            };
            // Toolbars, tooltips and popovers are not the window being worked in.
            if ok && rect.size.width >= 120.0 && rect.size.height >= 120.0 {
                return Some((
                    rect.origin.x + rect.size.width / 2.0,
                    rect.origin.y + rect.size.height / 2.0,
                ));
            }
        }
        None
    }
}

#[cfg(target_os = "macos")]
fn configure_platform(window: &WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};

    let Ok(ptr) = window.ns_window() else {
        return;
    };
    let ns_window = unsafe { &*(ptr as *const NSWindow) };
    ns_window.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    // Float above regular apps, status bars, and fullscreen spaces.
    ns_window.setLevel(1000);
    ns_window.setHidesOnDeactivate(false);
    ns_window.setCanHide(false);
    ns_window.setHasShadow(false);
    ns_window.setOpaque(false);
}

#[cfg(target_os = "macos")]
fn show_non_activating(window: &WebviewWindow) {
    use objc2_app_kit::NSWindow;

    let _ = window.set_ignore_cursor_events(true);
    if let Ok(ptr) = window.ns_window() {
        let ns_window = unsafe { &*(ptr as *const NSWindow) };
        ns_window.orderFrontRegardless();
    } else {
        let _ = window.show();
    }
}

#[cfg(target_os = "macos")]
fn hide_overlay(window: &WebviewWindow) {
    use objc2_app_kit::NSWindow;

    if let Ok(ptr) = window.ns_window() {
        let ns_window = unsafe { &*(ptr as *const NSWindow) };
        ns_window.orderOut(None);
    } else {
        let _ = window.hide();
    }
}

#[cfg(windows)]
fn configure_platform(window: &WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };

    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            let ex_style = GetWindowLongPtrW(hwnd.0, GWL_EXSTYLE);
            SetWindowLongPtrW(
                hwnd.0,
                GWL_EXSTYLE,
                ex_style | WS_EX_NOACTIVATE as isize | WS_EX_TOOLWINDOW as isize,
            );
        }
    }
}

#[cfg(windows)]
fn show_non_activating(window: &WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    };

    let _ = window.set_ignore_cursor_events(true);
    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            SetWindowPos(
                hwnd.0,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    } else {
        let _ = window.show();
    }
}

/// Hides through Win32 like `show_non_activating` shows: tao tracks visibility
/// itself and treats `hide()` as a no-op for a window it never showed.
#[cfg(windows)]
fn hide_overlay(window: &WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};

    if let Ok(hwnd) = window.hwnd() {
        // SAFETY: `hwnd` is the overlay's live top-level window handle.
        unsafe {
            ShowWindow(hwnd.0, SW_HIDE);
        }
    } else {
        let _ = window.hide();
    }
}

#[cfg(target_os = "linux")]
fn configure_platform(window: &WebviewWindow) {
    if let Ok(gtk_window) = window.gtk_window() {
        layer_shell::init(&gtk_window);
    }
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
fn configure_platform(_window: &WebviewWindow) {}

/// Optional wlr-layer-shell support through libgtk-layer-shell, loaded at run
/// time so Lomi starts without it. A regular Wayland window cannot place
/// itself or float above other windows; a layer surface on the overlay layer
/// stays on every workspace at the anchored edge and never takes keyboard focus.
/// Without the library, on X11 or on compositors without layer-shell (GNOME),
/// the overlay stays a regular always-on-top window.
#[cfg(target_os = "linux")]
mod layer_shell {
    use std::ffi::{c_char, c_int, c_void, CStr};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::OnceLock;

    use gtk::glib::translate::ToGlibPtr;
    use gtk::prelude::Cast;

    use super::Position;

    type Win = *mut gtk::ffi::GtkWindow;

    struct Api {
        init_for_window: unsafe extern "C" fn(Win),
        set_namespace: unsafe extern "C" fn(Win, *const c_char),
        set_layer: unsafe extern "C" fn(Win, c_int),
        set_anchor: unsafe extern "C" fn(Win, c_int, c_int),
        set_margin: unsafe extern "C" fn(Win, c_int, c_int),
        set_keyboard_mode: unsafe extern "C" fn(Win, c_int),
    }

    // GtkLayerShellLayer, GtkLayerShellEdge and GtkLayerShellKeyboardMode values.
    const LAYER_OVERLAY: c_int = 3;
    const EDGES: [c_int; 4] = [0, 1, 2, 3]; // left, right, top, bottom
    const KEYBOARD_NONE: c_int = 0;

    static ACTIVE: AtomicBool = AtomicBool::new(false);

    pub fn active() -> bool {
        ACTIVE.load(Ordering::Relaxed)
    }

    fn api() -> Option<&'static Api> {
        static API: OnceLock<Option<Api>> = OnceLock::new();
        // Called on the GTK main thread after GTK is initialized, as
        // gtk_layer_is_supported requires.
        API.get_or_init(|| unsafe { load() }).as_ref()
    }

    unsafe fn load() -> Option<Api> {
        // The handle is intentionally never closed: the pointers live for the process.
        let lib = unsafe {
            libc::dlopen(
                c"libgtk-layer-shell.so.0".as_ptr(),
                libc::RTLD_NOW | libc::RTLD_LOCAL,
            )
        };
        if lib.is_null() {
            return None;
        }
        let sym = |name: &CStr| -> Option<*mut c_void> {
            let ptr = unsafe { libc::dlsym(lib, name.as_ptr()) };
            (!ptr.is_null()).then_some(ptr)
        };
        // SAFETY: each symbol is transmuted to its C signature from gtk-layer-shell.h (>= 0.6).
        unsafe {
            let supported: unsafe extern "C" fn() -> c_int =
                std::mem::transmute(sym(c"gtk_layer_is_supported")?);
            if supported() == 0 {
                return None;
            }
            Some(Api {
                init_for_window: std::mem::transmute(sym(c"gtk_layer_init_for_window")?),
                set_namespace: std::mem::transmute(sym(c"gtk_layer_set_namespace")?),
                set_layer: std::mem::transmute(sym(c"gtk_layer_set_layer")?),
                set_anchor: std::mem::transmute(sym(c"gtk_layer_set_anchor")?),
                set_margin: std::mem::transmute(sym(c"gtk_layer_set_margin")?),
                set_keyboard_mode: std::mem::transmute(sym(c"gtk_layer_set_keyboard_mode")?),
            })
        }
    }

    fn raw(window: &gtk::ApplicationWindow) -> Win {
        window.upcast_ref::<gtk::Window>().to_glib_none().0
    }

    /// Must run before the window is realized, i.e. before its first show.
    pub fn init(window: &gtk::ApplicationWindow) {
        let Some(api) = api() else {
            return;
        };
        let window = raw(window);
        // SAFETY: `window` is a live, unrealized GtkWindow on the GTK main thread.
        unsafe {
            (api.init_for_window)(window);
            (api.set_namespace)(window, c"lomi-voice-bar".as_ptr());
            (api.set_layer)(window, LAYER_OVERLAY);
            (api.set_keyboard_mode)(window, KEYBOARD_NONE);
        }
        ACTIVE.store(true, Ordering::Relaxed);
    }

    /// Anchors the surface to the edge of `position`, centered along it.
    pub fn place(window: &gtk::ApplicationWindow, position: Position, margin: i32) {
        let Some(api) = api() else {
            return;
        };
        let edge = match position {
            Position::Left => 0,
            Position::Right => 1,
            Position::Top => 2,
            Position::Bottom => 3,
        };
        let window = raw(window);
        for e in EDGES {
            // SAFETY: `window` was initialized as a layer surface by `init`.
            unsafe {
                (api.set_anchor)(window, e, c_int::from(e == edge));
                (api.set_margin)(window, e, if e == edge { margin } else { 0 });
            }
        }
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn show_non_activating(window: &WebviewWindow) {
    let _ = window.set_always_on_top(true);
    let _ = window.set_skip_taskbar(true);
    // tao needs a realized GTK window for the input shape, so show first.
    let _ = window.show();
    let _ = window.set_ignore_cursor_events(true);
}

#[cfg(not(any(target_os = "macos", windows)))]
fn hide_overlay(window: &WebviewWindow) {
    let _ = window.hide();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn visibility_requires_enabled_active_session_and_inactive_main_window() {
        let mut state = State::default();
        assert!(!state.should_show());

        state.phase = Phase::Recording;
        assert!(!state.should_show(), "hidden while main window is focused");

        state.main_active = false;
        assert!(
            state.should_show(),
            "shown when user leaves main while recording"
        );

        state.phase = Phase::Transcribing;
        assert!(
            state.should_show(),
            "stays shown while transcribing in background"
        );

        state.phase = Phase::Starting;
        assert!(state.should_show(), "shown while starting in background");

        state.enabled = false;
        assert!(!state.should_show(), "hidden when disabled in settings");

        state.enabled = true;
        state.phase = Phase::Idle;
        assert!(!state.should_show(), "hidden when idle");
    }

    #[test]
    fn position_window_size_and_orientation() {
        assert!(!Position::Top.is_vertical());
        assert!(!Position::Bottom.is_vertical());
        assert!(Position::Left.is_vertical());
        assert!(Position::Right.is_vertical());

        assert_eq!(
            Position::Top.window_size(),
            (HORIZ_WINDOW_W, HORIZ_WINDOW_H)
        );
        assert_eq!(
            Position::Bottom.window_size(),
            (HORIZ_WINDOW_W, HORIZ_WINDOW_H)
        );
        assert_eq!(Position::Left.window_size(), (VERT_WINDOW_W, VERT_WINDOW_H));
        assert_eq!(
            Position::Right.window_size(),
            (VERT_WINDOW_W, VERT_WINDOW_H)
        );
    }

    #[test]
    fn places_bar_in_all_four_positions_with_five_percent_margin() {
        // 1920x1080 display, 48px bottom taskbar, scale 1.0.
        let mon = ((0, 0), (1920u32, 1080u32));
        let work = ((0, 0), (1920u32, 1032u32));
        let pad = OUTER_PAD as i32; // = 24

        // Top: centered horizontally, bar top at 5% of 1080 = 54px.
        let (x, y) = place(mon.0, mon.1, work.0, work.1, 1.0, Position::Top);
        assert_eq!(x, (1920 - HORIZ_WINDOW_W as i32) / 2);
        assert_eq!(y, 54 - pad);

        // Bottom: centered horizontally, bar bottom clears taskbar (1032 - 8 = 1024).
        let (x, y) = place(mon.0, mon.1, work.0, work.1, 1.0, Position::Bottom);
        assert_eq!(x, (1920 - HORIZ_WINDOW_W as i32) / 2);
        assert_eq!(y, 1024 + pad - HORIZ_WINDOW_H as i32);

        // Left: vertically centered, bar left edge at 54px.
        let (x, y) = place(mon.0, mon.1, work.0, work.1, 1.0, Position::Left);
        assert_eq!(x, 54 - pad);
        assert_eq!(y, (1080 - VERT_WINDOW_H as i32) / 2);

        // Right: vertically centered, bar right edge at 1920 - 54 = 1866px.
        let (x, y) = place(mon.0, mon.1, work.0, work.1, 1.0, Position::Right);
        assert_eq!(x, 1866 + pad - VERT_WINDOW_W as i32);
        assert_eq!(y, (1080 - VERT_WINDOW_H as i32) / 2);
    }

    #[test]
    fn respects_hidpi_and_secondary_monitor_offset() {
        // Secondary monitor to the left of primary at x=-3024, 3024x1964 @ 2x, 74px menu bar.
        let mon = ((-3024, 0), (3024u32, 1964u32));
        let work = ((-3024, 74), (3024u32, 1890u32));

        let (x, y) = place(mon.0, mon.1, work.0, work.1, 2.0, Position::Top);
        // win_w = (460 * 2).round() = 920; center_x = -3024 + (3024 - 920) / 2 = -1972.
        assert_eq!(x, -3024 + (3024 - 920) / 2);
        // margin = (1964 * 0.05).round() = 98; inset = (8 * 2).round() = 16.
        // bar_top = max(0 + 98, 74 + 16) = 98; pad = (24 * 2).round() = 48; y = 98 - 48 = 50.
        assert_eq!(y, 50);
    }

    #[test]
    fn preview_lifecycle_in_state() {
        let mut state = State::default();
        assert!(state.preview.is_none());

        // Set preview while recording.
        state.phase = Phase::Recording;
        state.preview = Some(Preview {
            text: "hello".into(),
            tentative: "world".into(),
        });
        assert!(state.preview.is_some());

        // Transitioning to Transcribing must not clear preview (mirrors set_phase logic).
        state.phase = Phase::Transcribing;
        if matches!(state.phase, Phase::Idle | Phase::Starting) {
            state.preview = None;
        }
        assert!(
            state.preview.is_some(),
            "preview preserved during Transcribing"
        );

        // Transitioning to Idle clears preview.
        state.phase = Phase::Idle;
        if matches!(state.phase, Phase::Idle | Phase::Starting) {
            state.preview = None;
        }
        assert!(state.preview.is_none(), "preview cleared at Idle");

        // Transitioning from Recording to Starting also clears.
        state.phase = Phase::Recording;
        state.preview = Some(Preview {
            text: "hi".into(),
            tentative: String::new(),
        });
        state.phase = Phase::Starting;
        if matches!(state.phase, Phase::Idle | Phase::Starting) {
            state.preview = None;
        }
        assert!(state.preview.is_none(), "preview cleared at Starting");
    }

    #[test]
    fn invalid_scale_falls_back_to_one() {
        let mon = ((0, 0), (1920u32, 1080u32));
        let work = ((0, 0), (1920u32, 1032u32));
        let expected = place(mon.0, mon.1, work.0, work.1, 1.0, Position::Left);
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert_eq!(
                place(mon.0, mon.1, work.0, work.1, bad, Position::Left),
                expected
            );
        }
    }
}
