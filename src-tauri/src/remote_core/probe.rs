//! Debug-only end-to-end probe of the device tunnel (plan-1.0 P3c measurements). With
//! `LOMI_TUNNEL_PROBE_FILE` set, once the core has a session and a ready link it registers the
//! device, opens the tunnel to the first Host, prints the approval code, waits for the Host's
//! directory, attaches the first terminal and writes one line per step with milliseconds since
//! the first attempt. Compiled out of release builds; nothing else uses it.

use super::{Cmd, Ids};
use crate::remote_client::{frame, Sink};
use serde_json::{json, Value};
use std::io::Write;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot};

struct Forward(mpsc::UnboundedSender<Vec<u8>>);

impl Sink for Forward {
    fn deliver(&self, frame: Vec<u8>) -> bool {
        self.0.send(frame).is_ok()
    }
}

static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();

/// One timestamped line (ms since the first call) in `LOMI_TUNNEL_PROBE_FILE`, if set.
pub(crate) fn note(line: impl FnOnce() -> String) {
    let Some(path) = std::env::var_os("LOMI_TUNNEL_PROBE_FILE") else {
        return;
    };
    let ms = START.get_or_init(Instant::now).elapsed().as_millis();
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = writeln!(f, "{ms} {}", line());
    }
}

pub(super) fn spawn(tx: mpsc::UnboundedSender<Cmd>, auth: crate::auth::AuthController) {
    // The automatic tunnel is opt-in; without it the probe only logs what the UI's tunnel does.
    let Some(path) = std::env::var_os("LOMI_TUNNEL_PROBE_FILE")
        .filter(|_| std::env::var_os("LOMI_TUNNEL_PROBE_OPEN").is_some())
    else {
        return;
    };
    tauri::async_runtime::spawn(async move {
        let t0 = Instant::now();
        let log = move |line: String| {
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&path)
            {
                let _ = writeln!(f, "{} {line}", t0.elapsed().as_millis());
            }
        };
        let (frames_tx, mut frames) = mpsc::unbounded_channel();
        let tunnel = loop {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let (reply, answer) = oneshot::channel::<Option<Ids>>();
            if tx.send(Cmd::Ids(reply)).is_err() {
                return;
            }
            let Ok(Some(ids)) = answer.await else {
                continue;
            };
            let (_, host) = match state_of(&tx).await {
                Some(x) => x,
                None => continue,
            };
            let store =
                super::KeyringStore::with_account(super::keyring_service(), "device-identity");
            let device =
                crate::remote_client::ensure_device(&store, &auth, &ids.account, &ids.device).await;
            let (device, seed) = match device {
                Ok(d) => d,
                Err(e) => {
                    log(format!("device-error {e}"));
                    continue;
                }
            };
            log("device-ready".into());
            let (reply, answer) = oneshot::channel();
            let _ = tx.send(Cmd::TunnelOpen {
                host_id: host,
                device,
                seed,
                sink: Box::new(Forward(frames_tx.clone())),
                reply,
            });
            match answer.await {
                Ok(Ok(t)) => break t,
                Ok(Err(e)) => log(format!("open-error {e}")),
                Err(_) => return,
            }
        };
        log(format!("tunnel-new {tunnel}"));
        let (mut directory, mut terminal) = (None, None);
        let mut first_terminal = false;
        while let Some(f) = frames.recv().await {
            let stream = u32::from_be_bytes([f[1], f[2], f[3], f[4]]);
            if f[0] == frame::EVENT {
                let e: Value = serde_json::from_slice(&f[5..]).unwrap_or_default();
                match e["type"].as_str() {
                    Some("tunnelState") | Some("controlPending") => {
                        log(format!("event {}", compact(&e)))
                    }
                    Some("streamOpened") => {
                        if e["kind"] == "directory" {
                            directory = e["stream"].as_u64();
                        }
                        log(format!("event {}", compact(&e)));
                    }
                    _ => {}
                }
                if e["state"] == "closed" {
                    return;
                }
            } else if Some(u64::from(stream)) == directory {
                let v = crate::remote_core::bridge::json_call(
                    0,
                    "directory.decodeMessage",
                    &json!({}),
                    &f[5..],
                );
                let Ok(v) = v else { continue };
                let ws = v["snapshot"]["workspaces"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                log(format!("directory workspaces={}", ws.len()));
                let pane = ws.iter().find_map(|w| {
                    w["terminals"].as_array()?.iter().find_map(|t| {
                        Some((
                            w["id"].clone(),
                            t["paneId"].clone(),
                            t["sessionEpoch"].clone(),
                        ))
                    })
                });
                if let (Some((w, p, s)), None) = (pane, terminal) {
                    let (reply, answer) = oneshot::channel();
                    let _ = tx.send(Cmd::TunnelOp {
                        tunnel,
                        op: "tunnel.openStream".into(),
                        args: json!({"kind": "terminal", "params": {
                            "workspaceId": w, "paneId": p, "sessionEpoch": s, "cols": 80, "rows": 24 }}),
                        bytes: Vec::new(),
                        reply,
                    });
                    terminal = answer.await.ok().and_then(Result::ok).flatten();
                    log(format!("terminal-stream-opened {terminal:?}"));
                }
            } else if Some(stream) == terminal && !first_terminal {
                first_terminal = true;
                log(format!("terminal-first-frame bytes={}", f.len() - 5));
            }
        }
    });
}

async fn state_of(tx: &mpsc::UnboundedSender<Cmd>) -> Option<((), String)> {
    let (reply, answer) = oneshot::channel();
    tx.send(Cmd::FirstHost(reply)).ok()?;
    Some(((), answer.await.ok()??))
}

fn compact(e: &Value) -> String {
    let mut e = e.clone();
    e["tunnel"] = Value::Null;
    e.to_string()
}
