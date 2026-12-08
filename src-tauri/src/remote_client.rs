//! Desktop client of the shared Remote core (plan-1.0 P3c): the adapter between the core's
//! device tunnel and the webview. Three small parts, all independent of Tauri so they are
//! unit tested here:
//!
//! * [`frame`]: the binary format of what a tunnel sends to the UI over a Tauri channel;
//! * [`Router`]: delivers the tunnel records of the core to the channel of their tunnel;
//! * [`ensure_device`]: this install's device identity. The 97-byte seed lives only in the
//!   OS keychain (never on disk or in the webview), is made by the core (`device.create`)
//!   and registered with `POST /remote/devices` (challenge, then the core's signature).
//!
//! The actor in `remote_core` owns the link and the tunnels; this module has no state of
//! its own beyond what it is handed.

use crate::remote_core::bridge::{self, Fail};
use crate::remote_core::engine::{core_id, DeviceInfo, TunnelOut};
use crate::remote_core::vault::SecretStore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::future::Future;
use zeroize::Zeroizing;

const SEED_BYTES: usize = 97;
/// First byte of a current identity blob; an older item (tag 0x01) is dropped, not migrated.
const SEED_TAG: u8 = 2;

/// Frames sent to the UI: `kind u8 | stream u32 BE | bytes`.
/// Kind 1 is one logical stream message (raw bytes); kind 2 an event (JSON in `bytes`,
/// stream 0), such as `tunnelState`, `controlPending` or `streamStarted`. Kind 3 is a
/// decoded terminal message (`terminal.decode`): three pad bytes, then the words and the
/// blob, so the words start at byte 8 of the frame and need no copy.
pub mod frame {
    pub const MESSAGE: u8 = 1;
    pub const EVENT: u8 = 2;
    pub const TERMINAL: u8 = 3;

    pub fn encode(kind: u8, stream: u32, bytes: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(5 + bytes.len());
        out.push(kind);
        out.extend(stream.to_be_bytes());
        out.extend(bytes);
        out
    }
}

/// Where the frames of one tunnel go (a Tauri channel; a recorder in tests).
pub trait Sink {
    /// False when the receiver is gone.
    fn deliver(&self, frame: Vec<u8>) -> bool;
}

impl Sink for Box<dyn Sink + Send> {
    fn deliver(&self, frame: Vec<u8>) -> bool {
        (**self).deliver(frame)
    }
}

/// Routes tunnel records to the sink of their tunnel by handle.
pub struct Router<S> {
    sinks: HashMap<u32, S>,
}

impl<S: Sink> Default for Router<S> {
    fn default() -> Self {
        Self {
            sinks: HashMap::new(),
        }
    }
}

impl<S: Sink> Router<S> {
    pub fn add(&mut self, tunnel: u32, sink: S) {
        self.sinks.insert(tunnel, sink);
    }

    /// Delivers one record. A closed tunnel's sink is dropped after its last event. Returns
    /// the tunnel when its receiver is gone and the tunnel should be closed.
    pub fn route(&mut self, out: TunnelOut) -> Option<u32> {
        let (tunnel, frame, closed) = match out {
            TunnelOut::Message {
                tunnel,
                stream,
                bytes,
            } => (tunnel, frame::encode(frame::MESSAGE, stream, &bytes), false),
            TunnelOut::Terminal {
                tunnel,
                stream,
                bytes,
            } => (
                tunnel,
                frame::encode(frame::TERMINAL, stream, &bytes),
                false,
            ),
            TunnelOut::Event { tunnel, event } => {
                let closed = event["type"] == "tunnelState" && event["state"] == "closed";
                let body = serde_json::to_vec(&event).unwrap_or_default();
                (tunnel, frame::encode(frame::EVENT, 0, &body), closed)
            }
        };
        let alive = self.sinks.get(&tunnel).map(|s| s.deliver(frame))?;
        if closed {
            self.sinks.remove(&tunnel);
            None
        } else if !alive {
            self.sinks.remove(&tunnel);
            Some(tunnel)
        } else {
            None
        }
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.sinks.len()
    }
}

/// The queue behind `Actor::apply`: actions run in the order they were produced, and actions
/// produced while draining go behind the ones already waiting instead of running at once.
pub struct Pump<T> {
    queue: std::collections::VecDeque<T>,
    running: bool,
}

impl<T> Default for Pump<T> {
    fn default() -> Self {
        Self {
            queue: Default::default(),
            running: false,
        }
    }
}

impl<T> Pump<T> {
    /// Queues `items`. True when the caller must drain; false when a drain is already running
    /// and will reach them.
    pub fn enter(&mut self, items: impl IntoIterator<Item = T>) -> bool {
        self.queue.extend(items);
        !std::mem::replace(&mut self.running, true)
    }

    pub fn next(&mut self) -> Option<T> {
        let item = self.queue.pop_front();
        if item.is_none() {
            self.running = false;
        }
        item
    }
}

/// What the keychain item holds: the secret seed of this install's device. The public bundle
/// (~14 KB with post-quantum keys, over the 2560-byte Windows credential limit) is derived
/// from the seed on every load and never stored; items of older builds that hold it still load.
#[derive(Serialize, Deserialize)]
struct Stored {
    account: String,
    device: String,
    /// Hex of the 97-byte seed blob.
    seed: String,
    #[serde(default, skip_serializing)]
    bundle: Value,
    registered: bool,
    auth_epoch: u64,
}

fn unhex(text: &str) -> Option<Zeroizing<Vec<u8>>> {
    if !text.len().is_multiple_of(2) || !text.is_ascii() {
        return None;
    }
    let mut out = Zeroizing::new(Vec::with_capacity(text.len() / 2));
    for i in (0..text.len()).step_by(2) {
        out.push(u8::from_str_radix(&text[i..i + 2], 16).ok()?);
    }
    Some(out)
}

fn hex(bytes: &[u8]) -> Zeroizing<String> {
    Zeroizing::new(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// `POST` of JSON to the Remote API with the desktop bearer.
pub trait DeviceHttp {
    fn post(
        &self,
        path: &str,
        body: &Value,
    ) -> impl Future<Output = Result<(u16, Value), String>> + Send;
}

const READ_RETRIES: usize = 4;
#[cfg(not(test))]
const READ_RETRY_PAUSE: std::time::Duration = std::time::Duration::from_millis(500);
#[cfg(test)]
const READ_RETRY_PAUSE: std::time::Duration = std::time::Duration::from_millis(5);

fn load(store: &dyn SecretStore, account: &str, device: &str) -> Option<Stored> {
    let got = store.get();
    #[cfg(debug_assertions)]
    crate::remote_core::probe::note(|| match &got {
        Ok(Some(t)) => match serde_json::from_str::<Stored>(t) {
            Ok(s) => format!(
                "device-load found account_match={} device_match={}",
                s.account == account,
                s.device == device
            ),
            Err(e) => format!("device-load parse-error {e}"),
        },
        Ok(None) => "device-load none".into(),
        Err(_) => "device-load read-error".into(),
    });
    let text = got.ok()??;
    let mut stored: Stored = serde_json::from_str(&text).ok()?;
    let seed = unhex(&stored.seed)?;
    if stored.account != account
        || stored.device != device
        || seed.len() != SEED_BYTES
        || seed[0] != SEED_TAG
    {
        return None;
    }
    stored.bundle = derive_bundle(account, device, &seed).ok()?;
    Some(stored)
}

/// The public bundle of the device whose seed blob is `seed`.
fn derive_bundle(account: &str, device: &str, seed: &[u8]) -> Result<Value, Fail> {
    let args = json!({ "accountId": core_id(account), "deviceId": core_id(device) });
    let data = bridge::call(0, "device.bundle", &args, seed)?;
    let info: Value = serde_json::from_slice(&data).map_err(|_| "DEVICE_STORE".to_owned())?;
    Ok(info["bundle"].clone())
}

fn save(store: &dyn SecretStore, stored: &Stored) -> Result<(), Fail> {
    let text = Zeroizing::new(serde_json::to_string(stored).map_err(|_| "DEVICE_STORE")?);
    store.set(&text).map_err(|_| "DEVICE_STORE".to_owned())
}

fn create(account: &str, device: &str) -> Result<Stored, Fail> {
    use ring::rand::SecureRandom;
    let mut random = Zeroizing::new([0u8; 96]);
    ring::rand::SystemRandom::new()
        .fill(&mut random[..])
        .map_err(|_| "DEVICE_CREATE_FAILED".to_owned())?;
    let args = json!({
        "accountId": core_id(account), "deviceId": core_id(device), "random": &*hex(&*random),
    });
    let data = Zeroizing::new(bridge::call(0, "device.create", &args, &[])?);
    // Record 1: `{bundle, fingerprint}`; record 2: the seed blob.
    let records = bridge::raw_records(&data);
    let info = records
        .iter()
        .find(|(t, _)| *t == 1)
        .and_then(|(_, b)| serde_json::from_slice::<Value>(b).ok());
    let seed = records.iter().find(|(t, _)| *t == 2).map(|(_, b)| *b);
    match (info, seed) {
        (Some(info), Some(seed)) if seed.len() == SEED_BYTES => Ok(Stored {
            account: account.to_owned(),
            device: device.to_owned(),
            seed: hex(seed).to_string(),
            bundle: info["bundle"].clone(),
            registered: false,
            auth_epoch: 1,
        }),
        _ => Err("DEVICE_CREATE_FAILED".to_owned()),
    }
}

/// [`ensure_device`] on the primary item, or on `fallback` when the primary cannot be read or
/// written (a keychain item bound to another code signature). The primary is never deleted.
pub async fn ensure_device_or_fallback(
    primary: &(impl SecretStore + Sync),
    fallback: &(impl SecretStore + Sync),
    http: &impl DeviceHttp,
    account: &str,
    device: &str,
) -> Result<(DeviceInfo, Zeroizing<Vec<u8>>), Fail> {
    // An identity already in the fallback item is reused, never made again.
    if load(primary, account, device).is_none() && load(fallback, account, device).is_some() {
        return ensure_device(fallback, http, account, device).await;
    }
    match ensure_device(primary, http, account, device).await {
        Err(code) if code == "DEVICE_STORE_UNREADABLE" || code == "DEVICE_STORE" => {
            ensure_device(fallback, http, account, device).await
        }
        other => other,
    }
}

/// This install's registered device identity for the session's account and device ids, and
/// its seed (wipe it after the `tunnel.new` it is for). Created and registered on first use.
pub async fn ensure_device(
    store: &(impl SecretStore + Sync),
    http: &impl DeviceHttp,
    account: &str,
    device: &str,
) -> Result<(DeviceInfo, Zeroizing<Vec<u8>>), Fail> {
    if device == "unregistered" {
        return Err("DEVICE_UNAVAILABLE".to_owned());
    }
    // A read can fail for a moment (a busy keychain reader): retry before judging the item.
    // An item that stays unreadable (an older build's signature) is never deleted here: a read
    // error is not proof that it is useless, and deleting would destroy the registered identity
    // (audit D3-6). The caller falls back to another item (`ensure_device_or_fallback`).
    let mut read = store.get();
    for _ in 0..READ_RETRIES {
        if read.is_ok() {
            break;
        }
        tokio::time::sleep(READ_RETRY_PAUSE).await;
        read = store.get();
    }
    if read.is_err() {
        return Err("DEVICE_STORE_UNREADABLE".into());
    }
    let mut stored = match load(store, account, device) {
        Some(s) => s,
        None => {
            #[cfg(debug_assertions)]
            crate::remote_core::probe::note(|| "device-create".into());
            let s = create(account, device)?;
            save(store, &s)?;
            s
        }
    };
    let seed = unhex(&stored.seed).ok_or("DEVICE_STORE")?;
    if !stored.registered {
        #[cfg(debug_assertions)]
        crate::remote_core::probe::note(|| "device-register".into());
        let first = http
            .post("/remote/devices", &json!({ "bundle": stored.bundle }))
            .await?;
        let challenge = match first {
            (200, ref v) => v["challenge"].as_str().map(str::to_owned),
            (s, _) => return Err(format!("DEVICE_REGISTRATION_{s}")),
        }
        .ok_or("DEVICE_REGISTRATION_BAD")?;
        let args = json!({
            "accountId": core_id(account), "deviceId": core_id(device), "challenge": challenge,
        });
        let signed = bridge::json_call(0, "device.signRegistration", &args, &seed)?;
        let signature = signed["signature"].as_str().ok_or("DEVICE_SIGN")?;
        let second = http
            .post(
                "/remote/devices",
                &json!({ "bundle": stored.bundle, "challenge": challenge, "signature": signature }),
            )
            .await?;
        let epoch = match second {
            (200, ref v) if v["device"].is_object() => v["device"]["authEpoch"]
                .as_str()
                .and_then(|e| e.parse::<u64>().ok())
                .or_else(|| v["device"]["authEpoch"].as_u64()),
            (s, _) => return Err(format!("DEVICE_REGISTRATION_{s}")),
        };
        stored.registered = true;
        stored.auth_epoch = epoch.filter(|e| *e > 0).unwrap_or(1);
        save(store, &stored)?;
    }
    let info = DeviceInfo {
        account: account.to_owned(),
        bundle: stored.bundle.clone(),
        auth_epoch: stored.auth_epoch,
    };
    Ok((info, seed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_core::vault::tests::MemSecrets;
    use crate::remote_core::vault::VaultError;
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Default)]
    struct Rec(Arc<Mutex<Vec<Vec<u8>>>>, bool);

    impl Sink for Rec {
        fn deliver(&self, frame: Vec<u8>) -> bool {
            self.0.lock().unwrap().push(frame);
            !self.1
        }
    }

    fn msg(tunnel: u32, stream: u32, bytes: &[u8]) -> TunnelOut {
        TunnelOut::Message {
            tunnel,
            stream,
            bytes: bytes.to_vec(),
        }
    }

    fn event(tunnel: u32, v: Value) -> TunnelOut {
        TunnelOut::Event { tunnel, event: v }
    }

    #[test]
    fn stored_identity_fits_every_platform_store_and_rederives_its_bundle() {
        let (acc, dev) = (
            "6f1c2a8e-0b4d-4e7a-9c3f-1d2e3f4a5b6c",
            "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d",
        );
        let stored = create(acc, dev).unwrap();
        let text = serde_json::to_string(&stored).unwrap();
        // Windows Credential Manager: 2560 bytes of UTF-16.
        assert!(text.len() * 2 <= 2560, "item is {} chars", text.len());
        let store = MemSecrets::default();
        store.set(&text).unwrap();
        let loaded = load(&store, acc, dev).unwrap();
        assert_eq!(loaded.bundle, stored.bundle);
        // An item of an older build (bundle stored) still loads.
        let mut old = serde_json::to_value(&stored).unwrap();
        old["bundle"] = stored.bundle.clone();
        store.set(&old.to_string()).unwrap();
        assert_eq!(load(&store, acc, dev).unwrap().bundle, stored.bundle);
    }

    #[test]
    fn records_reach_only_the_sink_of_their_tunnel() {
        let (a, b) = (Rec::default(), Rec::default());
        let mut router = Router::default();
        router.add(1, a.clone());
        router.add(2, b.clone());
        router.route(msg(1, 7, b"one"));
        router.route(msg(2, 9, b"two"));
        router.route(msg(3, 1, b"nobody"));
        assert_eq!(*a.0.lock().unwrap(), vec![frame::encode(1, 7, b"one")]);
        assert_eq!(*b.0.lock().unwrap(), vec![frame::encode(1, 9, b"two")]);
        // Stream ids are big-endian after the kind byte.
        assert_eq!(a.0.lock().unwrap()[0][..5], [1, 0, 0, 0, 7]);
    }

    #[test]
    fn decoded_terminal_messages_are_kind_three_frames() {
        let a = Rec::default();
        let mut router = Router::default();
        router.add(1, a.clone());
        router.route(TunnelOut::Terminal {
            tunnel: 1,
            stream: 4,
            bytes: vec![0, 0, 0, 9],
        });
        assert_eq!(
            *a.0.lock().unwrap(),
            vec![frame::encode(frame::TERMINAL, 4, &[0, 0, 0, 9])]
        );
    }

    #[test]
    fn events_are_json_frames_and_a_closed_tunnel_loses_its_sink_after_the_report() {
        let a = Rec::default();
        let mut router = Router::default();
        router.add(1, a.clone());
        router.route(event(
            1,
            json!({"type": "controlPending", "code": "123456"}),
        ));
        let closed = json!({"type": "tunnelState", "state": "closed", "reason": "peer_closed"});
        assert_eq!(router.route(event(1, closed)), None);
        assert_eq!(router.len(), 0);
        router.route(msg(1, 1, b"late"));
        let frames = a.0.lock().unwrap();
        assert_eq!(frames.len(), 2, "nothing is delivered after the close");
        assert_eq!(frames[0][0], frame::EVENT);
        let body: Value = serde_json::from_slice(&frames[0][5..]).unwrap();
        assert_eq!(body["code"], "123456");
    }

    #[test]
    fn a_gone_receiver_asks_for_the_tunnel_to_be_closed() {
        let mut router = Router::default();
        router.add(5, Rec(Arc::default(), true));
        assert_eq!(router.route(msg(5, 1, b"x")), Some(5));
        assert_eq!(router.len(), 0);
    }

    /// The same shape as `Actor::apply`: handling `X` yields a follow-up `N` through a
    /// re-entrant call. Run recursively (the old code) the log is `AXNB`.
    struct Rig {
        pump: Pump<char>,
        log: String,
    }

    impl Rig {
        fn apply(&mut self, items: Vec<char>) {
            if !self.pump.enter(items) {
                return;
            }
            while let Some(c) = self.pump.next() {
                self.log.push(c);
                if c == 'X' {
                    self.apply(vec!['N']);
                }
            }
        }
    }

    #[test]
    fn actions_produced_while_draining_run_after_the_older_ones() {
        let mut rig = Rig {
            pump: Pump::default(),
            log: String::new(),
        };
        rig.apply(vec!['A', 'X', 'B']);
        assert_eq!(rig.log, "AXBN");
        // The drain ended: the next call runs at once, and a nested one still queues.
        rig.apply(vec!['X', 'C']);
        assert_eq!(rig.log, "AXBNXCN");
    }

    struct FakeHttp {
        calls: Mutex<Vec<(String, Value)>>,
        status: u16,
    }

    impl DeviceHttp for FakeHttp {
        fn post(
            &self,
            path: &str,
            body: &Value,
        ) -> impl Future<Output = Result<(u16, Value), String>> + Send {
            let step2 = body.get("signature").is_some();
            self.calls
                .lock()
                .unwrap()
                .push((path.to_owned(), body.clone()));
            let status = self.status;
            async move {
                Ok(if step2 {
                    (status, json!({"device": {"authEpoch": "4"}}))
                } else {
                    (status, json!({"challenge": "ab".repeat(32)}))
                })
            }
        }
    }

    const ACC: &str = "11111111-1111-4111-8111-111111111111";
    const DEV: &str = "22222222-2222-4222-8222-222222222222";

    #[tokio::test]
    async fn the_identity_is_made_once_registered_once_and_kept_in_the_keychain() {
        let store = MemSecrets::default();
        let http = FakeHttp {
            calls: Mutex::default(),
            status: 200,
        };
        let (info, seed) = ensure_device(&store, &http, ACC, DEV).await.unwrap();
        assert_eq!((seed.len(), info.auth_epoch), (97, 4));
        let calls = http.calls.lock().unwrap().clone();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].0, "/remote/devices");
        assert_eq!(calls[1].1["signature"].as_str().unwrap().len(), 6746);
        // The seed is in the keychain item, not in what the caller can persist elsewhere.
        assert!(store
            .value
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .contains(&*hex(&seed)));

        // The second call finds it registered: no request, same identity.
        let (again, seed2) = ensure_device(&store, &http, ACC, DEV).await.unwrap();
        assert_eq!(http.calls.lock().unwrap().len(), 2);
        assert_eq!((&again.bundle, &*seed2), (&info.bundle, &*seed));

        // Another account or device on the same install gets a new identity.
        let (other, _) = ensure_device(&store, &http, ACC, "33333333-3333-4333-8333-333333333333")
            .await
            .unwrap();
        assert_ne!(other.bundle, again.bundle);
    }

    #[tokio::test]
    async fn an_identity_of_the_old_format_is_replaced_by_a_new_one() {
        let store = MemSecrets::default();
        let http = FakeHttp {
            calls: Mutex::default(),
            status: 200,
        };
        let old = Stored {
            account: ACC.into(),
            device: DEV.into(),
            seed: hex(&[1u8; SEED_BYTES]).to_string(),
            bundle: json!({}),
            registered: true,
            auth_epoch: 1,
        };
        save(&store, &old).unwrap();
        let (_, seed) = ensure_device(&store, &http, ACC, DEV).await.unwrap();
        assert_eq!(seed[0], SEED_TAG);
        // Registered again with the new key.
        assert_eq!(http.calls.lock().unwrap().len(), 2);
    }

    /// A keychain item this build cannot read, delete or overwrite.
    struct Locked;

    impl SecretStore for Locked {
        fn get(&self) -> Result<Option<Zeroizing<String>>, VaultError> {
            Err(VaultError)
        }
        fn set(&self, _: &str) -> Result<(), VaultError> {
            Err(VaultError)
        }
        fn delete(&self) -> Result<(), VaultError> {
            Err(VaultError)
        }
    }

    /// Readable only as an error, but deletable, like an item from an older signature; counts
    /// the deletions.
    #[derive(Default)]
    struct Stale(Mutex<u32>);

    impl SecretStore for Stale {
        fn get(&self) -> Result<Option<Zeroizing<String>>, VaultError> {
            Err(VaultError)
        }
        fn set(&self, _: &str) -> Result<(), VaultError> {
            Err(VaultError)
        }
        fn delete(&self) -> Result<(), VaultError> {
            *self.0.lock().unwrap() += 1;
            Ok(())
        }
    }

    // Regression for audit D3-6: a read error must not delete the registered identity.
    #[tokio::test]
    async fn an_unreadable_identity_is_never_deleted_and_the_fallback_item_is_used() {
        let http = FakeHttp {
            calls: Mutex::default(),
            status: 200,
        };
        let stale = Stale::default();
        assert_eq!(
            ensure_device(&stale, &http, ACC, DEV).await.err().unwrap(),
            "DEVICE_STORE_UNREADABLE"
        );
        let fallback = MemSecrets::default();
        let (_, seed) = ensure_device_or_fallback(&stale, &fallback, &http, ACC, DEV)
            .await
            .unwrap();
        assert_eq!(seed.len(), 97);
        assert!(fallback.value.lock().unwrap().is_some());
        assert_eq!(
            *stale.0.lock().unwrap(),
            0,
            "the unreadable item was not deleted"
        );
    }

    /// Fails its first reads, then answers like a store holding the identity.
    struct Flaky(MemSecrets, Mutex<u32>, Mutex<u32>);

    impl SecretStore for Flaky {
        fn get(&self) -> Result<Option<Zeroizing<String>>, VaultError> {
            let mut n = self.1.lock().unwrap();
            if *n > 0 {
                *n -= 1;
                return Err(VaultError);
            }
            self.0.get()
        }
        fn set(&self, v: &str) -> Result<(), VaultError> {
            self.0.set(v)
        }
        fn delete(&self) -> Result<(), VaultError> {
            *self.2.lock().unwrap() += 1;
            self.0.delete()
        }
    }

    #[tokio::test]
    async fn reconnecting_reuses_the_identity_despite_transient_read_errors() {
        let http = FakeHttp {
            calls: Mutex::default(),
            status: 200,
        };
        let store = Flaky(MemSecrets::default(), Mutex::new(0), Mutex::new(0));
        ensure_device(&store, &http, ACC, DEV).await.unwrap();
        for _ in 0..10 {
            *store.1.lock().unwrap() = 2;
            ensure_device(&store, &http, ACC, DEV).await.unwrap();
        }
        // One creation and registration (two POSTs) and no deletion in 11 connects.
        assert_eq!(http.calls.lock().unwrap().len(), 2);
        assert_eq!(*store.2.lock().unwrap(), 0);
    }

    #[tokio::test]
    async fn an_undeletable_identity_falls_back_to_another_item() {
        let http = FakeHttp {
            calls: Mutex::default(),
            status: 200,
        };
        assert_eq!(
            ensure_device(&Locked, &http, ACC, DEV).await.err().unwrap(),
            "DEVICE_STORE_UNREADABLE"
        );
        let fallback = MemSecrets::default();
        ensure_device_or_fallback(&Locked, &fallback, &http, ACC, DEV)
            .await
            .unwrap();
        assert!(fallback.value.lock().unwrap().is_some());
    }

    #[tokio::test]
    async fn a_refused_registration_is_reported_and_not_marked_done() {
        let store = MemSecrets::default();
        let http = FakeHttp {
            calls: Mutex::default(),
            status: 403,
        };
        let err = ensure_device(&store, &http, ACC, DEV).await.err().unwrap();
        assert_eq!(err, "DEVICE_REGISTRATION_403");
        assert!(!store
            .value
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .contains("\"registered\":true"));
        assert_eq!(
            ensure_device(&store, &http, ACC, "unregistered")
                .await
                .err()
                .unwrap(),
            "DEVICE_UNAVAILABLE"
        );
    }
}
