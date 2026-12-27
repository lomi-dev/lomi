//! Language-server process bridge. The webview owns the LSP client; this module
//! only spawns servers from a fixed catalog and pipes framed JSON-RPC bodies.

use std::{
    collections::HashMap,
    io::{BufRead, Read, Write},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicU32, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
};

use serde::Serialize;
use tauri::{ipc::Channel, State, Window};

const MAX_SERVERS: usize = 16;
const MAX_BODY: usize = 64 * 1024 * 1024;
const MAX_HEADER_LINE: u64 = 8 * 1024;
const STDERR_TAIL: usize = 4096;

/// Server id -> candidate (binary, argv) pairs; the first installed one wins.
type Candidate = (&'static str, &'static [&'static str]);
const CATALOG: &[(&str, &[Candidate])] = &[
    (
        "typescript",
        &[("typescript-language-server", &["--stdio"])],
    ),
    ("rust", &[("rust-analyzer", &[])]),
    (
        "python",
        &[
            ("pyright-langserver", &["--stdio"]),
            ("basedpyright-langserver", &["--stdio"]),
            ("pylsp", &[]),
        ],
    ),
    ("go", &[("gopls", &[])]),
    ("clangd", &[("clangd", &[])]),
    ("css", &[("vscode-css-language-server", &["--stdio"])]),
    ("html", &[("vscode-html-language-server", &["--stdio"])]),
    ("json", &[("vscode-json-language-server", &["--stdio"])]),
    ("yaml", &[("yaml-language-server", &["--stdio"])]),
];

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LspEvent {
    Message { message: String },
    Exit { code: Option<i32>, stderr: String },
}

struct Server {
    pid: u32,
    child: Arc<Mutex<Child>>,
    stdin: mpsc::Sender<String>,
}

impl Server {
    fn kill(&self) {
        #[cfg(unix)]
        // SAFETY: the server was spawned with process_group(0) and is not reaped
        // while it is still registered, so the pid cannot have been reused.
        unsafe {
            libc::kill(-(self.pid as i32), libc::SIGKILL);
        }
        // npm `.cmd` shims start node as a child: kill the whole tree.
        #[cfg(windows)]
        {
            let mut taskkill = Command::new("taskkill");
            taskkill.args(["/T", "/F", "/PID", &self.pid.to_string()]);
            std::os::windows::process::CommandExt::creation_flags(&mut taskkill, 0x08000000);
            let _ = taskkill.status();
        }
        let _ = self.child.lock().unwrap().kill();
    }
}

#[derive(Default)]
pub struct Lsp {
    next: AtomicU32,
    servers: Arc<Mutex<HashMap<u32, Server>>>,
}

impl Lsp {
    pub fn stop_all(&self) {
        for (_, server) in self.servers.lock().unwrap().drain() {
            server.kill();
        }
    }
}

/// Stops servers when the main webview (re)loads, since its client state is gone.
pub fn page_load(view: &tauri::Webview, payload: &tauri::webview::PageLoadPayload<'_>) {
    if view.label() == "main" && matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
        if let Some(state) = tauri::Manager::try_state::<Lsp>(view) {
            state.stop_all();
        }
    }
}

/// Reads one Content-Length framed body; `Ok(None)` is a clean EOF between messages.
fn read_message<R: BufRead>(reader: &mut R) -> Result<Option<String>, String> {
    let mut length = None;
    let mut first = true;
    loop {
        let mut line = Vec::new();
        reader
            .by_ref()
            .take(MAX_HEADER_LINE + 1)
            .read_until(b'\n', &mut line)
            .map_err(|e| e.to_string())?;
        if line.is_empty() && first {
            return Ok(None);
        }
        first = false;
        if line.len() as u64 > MAX_HEADER_LINE || line.last() != Some(&b'\n') {
            return Err("Malformed LSP header.".into());
        }
        let line = String::from_utf8_lossy(&line);
        let line = line.trim_end_matches(['\r', '\n']);
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                length = Some(
                    value
                        .trim()
                        .parse::<usize>()
                        .map_err(|_| "Invalid Content-Length.")?,
                );
            }
        }
    }
    let length = length.ok_or("Missing Content-Length.")?;
    if length > MAX_BODY {
        return Err("LSP message is too large.".into());
    }
    let mut body = Vec::new();
    reader
        .by_ref()
        .take(length as u64)
        .read_to_end(&mut body)
        .map_err(|e| e.to_string())?;
    if body.len() != length {
        return Err("Truncated LSP message.".into());
    }
    String::from_utf8(body)
        .map(Some)
        .map_err(|_| "LSP message is not UTF-8.".into())
}

/// Per-user tool folders that a GUI launch on macOS does not have in PATH.
fn extra_dirs() -> Vec<std::path::PathBuf> {
    let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) else {
        return Vec::new();
    };
    let home = std::path::PathBuf::from(home);
    [
        ".cargo/bin",
        "go/bin",
        ".bun/bin",
        ".volta/bin",
        ".npm-global/bin",
    ]
    .iter()
    .map(|dir| home.join(dir))
    .collect()
}

fn find_binary(name: &str) -> Option<std::path::PathBuf> {
    // npm installs `.cmd` shims on Windows; the resolver matches exact file names.
    let suffixes: &[&str] = if cfg!(windows) {
        &[".cmd", ".exe"]
    } else {
        &[""]
    };
    suffixes.iter().find_map(|suffix| {
        let file = format!("{name}{suffix}");
        crate::cli_bin::resolve(&file).or_else(|| {
            extra_dirs()
                .into_iter()
                .map(|dir| dir.join(&file))
                .find(|path| path.is_file())
        })
    })
}

/// PATH for the server: its own folder (node next to npm shims), the caller's
/// PATH and the usual tool folders, so servers find node, cargo or go.
fn server_path(binary: &std::path::Path) -> Option<std::ffi::OsString> {
    let mut dirs: Vec<std::path::PathBuf> = binary
        .parent()
        .map(|dir| dir.to_path_buf())
        .into_iter()
        .collect();
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    dirs.extend(extra_dirs());
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(std::path::PathBuf::from));
    std::env::join_paths(dirs).ok()
}

fn spawn(root: &str, server: &str) -> Result<Child, String> {
    let root = std::fs::canonicalize(root).map_err(|e| format!("Cannot open directory: {e}"))?;
    if !root.is_dir() {
        return Err("The selected path is not a directory.".into());
    }
    let (_, candidates) = CATALOG
        .iter()
        .find(|(id, _)| *id == server)
        .ok_or("UNKNOWN_SERVER")?;
    let (path, args) = candidates
        .iter()
        .find_map(|(name, args)| find_binary(name).map(|path| (path, *args)))
        .ok_or_else(|| {
            let names: Vec<_> = candidates.iter().map(|(name, _)| *name).collect();
            format!("NOT_INSTALLED:{}", names.join(","))
        })?;
    let mut command = Command::new(&path);
    if let Some(search) = server_path(&path) {
        command.env("PATH", search);
    }
    command
        .args(args)
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x08000000); // CREATE_NO_WINDOW
    command.spawn().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn lsp_start(
    window: Window,
    state: State<'_, Lsp>,
    root: String,
    server: String,
    events: Channel<LspEvent>,
) -> Result<u32, String> {
    crate::files::main_window(&window)?;
    // Held across the spawn so the limit check and registration are atomic.
    let mut servers = state.servers.lock().unwrap();
    if servers.len() >= MAX_SERVERS {
        return Err("TOO_MANY".into());
    }
    let mut child = spawn(&root, &server)?;
    let pid = child.id();
    let (Some(mut stdin), Some(stdout), Some(mut stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        let _ = child.kill();
        return Err("The language server pipes are unavailable.".into());
    };
    let id = state.next.fetch_add(1, Ordering::Relaxed) + 1;
    let child = Arc::new(Mutex::new(child));

    // One writer thread keeps message order without blocking the caller.
    let (tx, rx) = mpsc::channel::<String>();
    thread::spawn(move || {
        for body in rx {
            let frame = format!("Content-Length: {}\r\n\r\n{body}", body.len());
            if stdin
                .write_all(frame.as_bytes())
                .and_then(|_| stdin.flush())
                .is_err()
            {
                break;
            }
        }
    });

    // Drained continuously so a chatty server never blocks on a full pipe.
    let tail = thread::spawn(move || {
        let mut tail = Vec::new();
        let mut buffer = [0u8; 2048];
        while let Ok(n) = stderr.read(&mut buffer) {
            if n == 0 {
                break;
            }
            tail.extend_from_slice(&buffer[..n]);
            let excess = tail.len().saturating_sub(STDERR_TAIL);
            tail.drain(..excess);
        }
        tail
    });

    let registry = state.servers.clone();
    let reaped = child.clone();
    thread::spawn(move || {
        let mut reader = std::io::BufReader::new(stdout);
        while let Ok(Some(message)) = read_message(&mut reader) {
            if events.send(LspEvent::Message { message }).is_err() {
                break;
            }
        }
        // Unregister first so a concurrent stop cannot signal a reaped pid.
        let known = registry.lock().unwrap().remove(&id);
        if let Some(server) = known {
            server.kill();
        }
        let code = reaped.lock().unwrap().wait().ok().and_then(|s| s.code());
        let stderr = String::from_utf8_lossy(&tail.join().unwrap_or_default()).into_owned();
        let _ = events.send(LspEvent::Exit { code, stderr });
    });

    servers.insert(
        id,
        Server {
            pid,
            child,
            stdin: tx,
        },
    );
    Ok(id)
}

#[tauri::command]
pub fn lsp_send(
    window: Window,
    state: State<'_, Lsp>,
    id: u32,
    message: String,
) -> Result<(), String> {
    crate::files::main_window(&window)?;
    let servers = state.servers.lock().unwrap();
    let server = servers.get(&id).ok_or("NOT_RUNNING")?;
    server.stdin.send(message).map_err(|_| "NOT_RUNNING".into())
}

#[tauri::command]
pub fn lsp_stop(window: Window, state: State<'_, Lsp>, id: u32) -> Result<(), String> {
    crate::files::main_window(&window)?;
    // Killed under the registry lock; the reader thread unregisters before it reaps.
    let mut servers = state.servers.lock().unwrap();
    if let Some(server) = servers.remove(&id) {
        server.kill();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufReader, Cursor};

    #[test]
    fn reads_several_messages_from_one_buffer() {
        let data = "Content-Length: 2\r\n\r\n{}content-length: 3\r\nContent-Type: x\r\n\r\n[1]";
        let mut reader = Cursor::new(data.as_bytes());
        assert_eq!(read_message(&mut reader).unwrap().as_deref(), Some("{}"));
        assert_eq!(read_message(&mut reader).unwrap().as_deref(), Some("[1]"));
    }

    #[test]
    fn counts_utf8_bytes_and_ends_cleanly() {
        let data = "Content-Length: 4\r\n\r\n\"é\"Content-Length: 1\r\n\r\n1";
        let mut reader = Cursor::new(data.as_bytes());
        assert_eq!(read_message(&mut reader).unwrap().as_deref(), Some("\"é\""));
        assert_eq!(read_message(&mut reader).unwrap().as_deref(), Some("1"));
        assert_eq!(read_message(&mut reader).unwrap(), None);
    }

    #[test]
    fn handles_headers_split_across_reads() {
        let data = b"Content-Length: 3\r\n\r\nabcContent-Length: 1\r\n\r\nz";
        let mut reader = BufReader::with_capacity(1, Cursor::new(&data[..]));
        assert_eq!(read_message(&mut reader).unwrap().as_deref(), Some("abc"));
        assert_eq!(read_message(&mut reader).unwrap().as_deref(), Some("z"));
    }

    #[test]
    fn rejects_oversized_and_malformed_input() {
        let big = format!("Content-Length: {}\r\n\r\n", MAX_BODY + 1);
        assert!(read_message(&mut Cursor::new(big.as_bytes())).is_err());
        assert!(read_message(&mut Cursor::new(&b"X: 1\r\n\r\n"[..])).is_err());
        assert!(read_message(&mut Cursor::new(&b"Content-Length: 9\r\n\r\nabc"[..])).is_err());
        assert!(read_message(&mut Cursor::new(&b"Content-Length: 3\r\n"[..])).is_err());
    }
}
