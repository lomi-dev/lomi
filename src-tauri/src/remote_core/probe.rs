//! Debug-only end-to-end probe of the device tunnel (plan-1.0 P3c measurements). With
//! `LOMI_TUNNEL_PROBE_FILE` set, once the core has a session and a ready link it registers the
//! device, opens the tunnel to the first Host, prints the approval code, waits for the Host's
//! directory, attaches the first terminal and writes one line per step with milliseconds since
//! the first attempt. `LOMI_TUNNEL_PROBE_ECHO=<n>` then claims the terminal and types `n` keys
//! (each followed by a backspace), logging `echo-ms` from sending a key to the next delta.
//! Compiled out of release builds; nothing else uses it.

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
        let samples: u32 = std::env::var("LOMI_TUNNEL_PROBE_ECHO")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        // 0 idle, 1 claim sent, 2 key sent (waiting for its echo), 3 backspace sent.
        let (mut phase, mut seq, mut done, mut sent) = (0u8, 0u64, 0u32, Instant::now());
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
                        // Only a live session can be attached (stopped ones have no epoch).
                        (!t["sessionEpoch"].is_null()).then_some(())?;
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
                    let opened = answer.await;
                    if let Ok(Err(e)) = &opened {
                        log(format!("terminal-open-error {e}"));
                    }
                    terminal = opened.ok().and_then(Result::ok).flatten();
                    log(format!("terminal-stream-opened {terminal:?}"));
                }
            } else if Some(stream) == terminal {
                if !first_terminal {
                    first_terminal = true;
                    log(format!("terminal-first-frame bytes={}", f.len() - 5));
                    if samples > 0 {
                        phase = 1;
                        type_on(&tx, tunnel, stream, json!({"kind": "claim"}), &[]).await;
                    }
                }
                // Words start at byte 8; word 0 is the message kind (6 lease, 2 delta, 10 error).
                let kind = f
                    .get(8..12)
                    .map_or(0, |k| u32::from_le_bytes([k[0], k[1], k[2], k[3]]));
                let mut key = |bytes: &'static [u8]| {
                    seq += 1;
                    (json!({"kind": "input", "inputSeq": seq}), bytes)
                };
                match (phase, kind) {
                    (_, 10) if phase > 0 => {
                        log("echo-error".into());
                        phase = 0;
                    }
                    (1, 6) | (3, 2) if done < samples => {
                        let (m, b) = key(b"x");
                        sent = Instant::now();
                        phase = 2;
                        type_on(&tx, tunnel, stream, m, b).await;
                    }
                    (2, 1 | 2) => {
                        done += 1;
                        log(format!("echo-ms {} {}", done, sent.elapsed().as_millis()));
                        phase = 3;
                        let (m, b) = key(b"\x7f");
                        type_on(&tx, tunnel, stream, m, b).await;
                    }
                    (3, 2) => {
                        log("echo-done".into());
                        phase = 0;
                    }
                    _ => {}
                }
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

/// One encoded terminal client message on the terminal stream.
async fn type_on(
    tx: &mpsc::UnboundedSender<Cmd>,
    tunnel: u32,
    stream: u32,
    message: Value,
    bytes: &[u8],
) {
    let Ok(wire) = crate::remote_core::bridge::call(0, "terminal.encode", &message, bytes) else {
        return;
    };
    let (reply, answer) = oneshot::channel();
    let _ = tx.send(Cmd::TunnelOp {
        tunnel,
        op: "tunnel.send".into(),
        args: json!({ "stream": stream }),
        bytes: wire,
        reply,
    });
    let _ = answer.await;
}
