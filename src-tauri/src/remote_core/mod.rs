//! Native host of the shared Remote core (plan-1.0 P2.19), always compiled
//! and active only when the build pins `LOMI_REMOTE_CONTRACT_HASH`.
//!
//! One actor owns the sans-I/O [`engine::Engine`] and performs its I/O: the session
//! exchange over the existing desktop HTTP stack with the desktop bearer (which never
//! leaves Rust), the relay link over `tokio-tungstenite`, and the encrypted directory in
//! `app_data` with its key in the OS keychain. The webview only receives state and timing
//! marks over a Tauri channel, so Rust is the single source of truth for the Host list.

pub(crate) mod bridge;
pub(crate) mod engine;
pub(crate) mod pairing;
#[cfg(debug_assertions)]
pub(crate) mod probe;
pub(crate) mod vault;

use crate::auth::controller::CoreIdentity;
use crate::remote_client::{self, Pump, Router, Sink};
use engine::{CoreState, DeviceInfo, Engine, Exchange, Ids, NameHint, Out, Status, RETRY_MS};
use futures_util::{SinkExt, StreamExt};
use lomi_remote_core::link::Now;
use serde::Serialize;
use serde_json::json;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{
    ipc::{Channel as IpcChannel, InvokeResponseBody},
    Manager, State, Webview, Window,
};
use tokio::sync::{mpsc, oneshot};
#[cfg(not(debug_assertions))]
use tokio_tungstenite::connect_async;
#[cfg(debug_assertions)]
use tokio_tungstenite::connect_async_tls_with_config;
use tokio_tungstenite::tungstenite::Message;
use vault::{FileVault, KeyringStore, SecretStore as Vault_SecretStore, Vault};

const WIPE_RETRY: Duration = Duration::from_secs(5);
/// Least time between two session exchanges that the user or a repeated start asks for.
const USER_SESSION_INTERVAL: Duration = Duration::from_secs(30);
/// A wipe command reports failure when the vault does not confirm in this time.
const WIPE_CONFIRM: Duration = Duration::from_secs(10);
const MAX_NAME_HINTS: usize = 512;
const MAX_NAME_BYTES: usize = 256;

/// The server's `REMOTE_SESSION_CONTRACT_HASH` this build speaks; 64 lowercase hex.
fn contract_hash() -> Option<&'static str> {
    option_env!("LOMI_REMOTE_CONTRACT_HASH").filter(|h| valid_hash(h))
}

fn valid_hash(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The configured relay endpoint is normalised to the device link path on its own origin.
fn link_url(endpoint: &str) -> Option<String> {
    let mut url = tauri::Url::parse(endpoint).ok()?;
    if url.scheme() != "wss" {
        return None;
    }
    url.set_path("/relay");
    url.set_query(None);
    Some(url.to_string())
}

fn enabled_link_url() -> Option<String> {
    contract_hash()?;
    link_url(option_env!("LOMI_HOST_RELAY_ENDPOINT")?)
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum CoreEvent {
    State {
        state: CoreState,
    },
    Mark {
        name: &'static str,
        detail: Option<serde_json::Value>,
    },
}

enum Cmd {
    Subscribe(IpcChannel<CoreEvent>),
    Start {
        expected_account: Option<String>,
    },
    AuthChanged,
    Names(Vec<NameHint>),
    Renew,
    /// The UI just authorized this device: ask for the session now, whatever the spacing.
    Authorized,
    Wipe(oneshot::Sender<bool>),
    /// Account and device ids of the directory in use, for the device identity.
    Ids(oneshot::Sender<Option<Ids>>),
    TunnelOpen {
        host_id: String,
        device: DeviceInfo,
        seed: zeroize::Zeroizing<Vec<u8>>,
        sink: Box<dyn Sink + Send>,
        reply: oneshot::Sender<Result<u32, String>>,
    },
    TunnelOp {
        tunnel: u32,
        op: String,
        args: serde_json::Value,
        bytes: Vec<u8>,
        reply: oneshot::Sender<Result<Option<u32>, String>>,
    },
    /// Viewer: a new pairing code (`directory.pairCodeNew`), held by the core.
    PairCodeNew {
        device_fp: String,
        viewer_host_fp: Option<String>,
        reply: oneshot::Sender<Result<serde_json::Value, String>>,
    },
    /// Wipes the held code; the reply says whether there was one.
    PairCodeCancel(oneshot::Sender<bool>),
    /// The embedded Host verified a pair: hand its partner Host key to the core.
    TrustPair {
        pair_id: String,
        epoch: String,
        host_fp: Option<String>,
        check: Option<String>,
    },
    PairState(oneshot::Sender<Option<engine::PairView>>),
    /// Debug probe: the first Host of the list.
    #[cfg(debug_assertions)]
    FirstHost(oneshot::Sender<Option<String>>),
}

/// The binary Tauri channel of one tunnel.
struct TunnelSink(IpcChannel<InvokeResponseBody>);

impl Sink for TunnelSink {
    fn deliver(&self, frame: Vec<u8>) -> bool {
        self.0.send(InvokeResponseBody::Raw(frame)).is_ok()
    }
}

enum Io {
    Open(u64),
    Message(u64, Vec<u8>),
    Closed(u64),
    /// A direct tunnel's socket (tunnel handle, socket generation): connected, read, or ended
    /// (`connectFailed`, `socketClosed` or `socketError`).
    DirectOpened(u32, u64),
    DirectData(u32, u64, Vec<u8>),
    DirectClosed(u32, u64, &'static str),
    /// Session exchange result: (epoch, user, status, body) or a local error code.
    Session(u64, Result<(String, u16, Vec<u8>), String>),
    Vault(VaultEvent),
}

/// Keychain and file calls can block (a Secret Service prompt, a locked keychain), so one
/// worker thread performs them in order and the actor never waits for it.
enum VaultJob {
    Load(String),
    Persist(Ids, u32),
    Wipe,
}

enum VaultEvent {
    Loaded(Result<Option<(Ids, u32)>, ()>),
    Wiped(bool),
}

fn vault_worker(
    mut vault: Box<dyn Vault>,
    device: Box<dyn Vault_SecretStore>,
    jobs: std::sync::mpsc::Receiver<VaultJob>,
    io: mpsc::UnboundedSender<Io>,
) {
    while let Ok(job) = jobs.recv() {
        let event = match job {
            VaultJob::Load(user) => {
                let loaded = vault::open_for(&mut *vault, &user).map_err(|_| ());
                #[cfg(debug_assertions)]
                probe::note(|| {
                    format!(
                        "vault-load {}",
                        match &loaded {
                            Ok(Some(_)) => "found",
                            Ok(None) => "none",
                            Err(()) => "error",
                        }
                    )
                });
                Some(VaultEvent::Loaded(loaded))
            }
            VaultJob::Persist(ids, dir) => {
                // Best effort: the next change seals again.
                let _result = vault::persist(&mut *vault, &ids, dir);
                #[cfg(debug_assertions)]
                probe::note(|| format!("vault-persist ok={}", _result.is_ok()));
                None
            }
            // The device identity goes with the directory: logout, revoke and a changed account
            // leave nothing of this install's Remote identity in the keychain.
            VaultJob::Wipe => {
                let (dir, id) = (vault.wipe().is_ok(), device.delete().is_ok());
                Some(VaultEvent::Wiped(dir && id))
            }
        };
        if let Some(event) = event {
            let _ = io.send(Io::Vault(event));
        }
    }
}

enum SockCmd {
    Send(Vec<u8>),
    Close,
}

/// The registered identity for one account and device id pair.
struct CachedDevice {
    account: String,
    device: String,
    info: DeviceInfo,
    seed: zeroize::Zeroizing<Vec<u8>>,
}

type DeviceCache = std::sync::Arc<tokio::sync::Mutex<Option<CachedDevice>>>;

/// Drops the cached identity; `Zeroizing` overwrites the seed. Waits for a registration that holds the lock.
async fn clear_device(cache: &tokio::sync::Mutex<Option<CachedDevice>>) {
    cache.lock().await.take();
}

#[derive(Default)]
pub(crate) struct RemoteCore {
    tx: Mutex<Option<mpsc::UnboundedSender<Cmd>>>,
    /// One device creation and registration at a time; holds the identity once known, so a
    /// reconnect never reads the keychain again.
    device: DeviceCache,
}

impl RemoteCore {
    fn sender(
        &self,
        app: &tauri::AppHandle,
        auth: &crate::auth::AuthController,
    ) -> Result<mpsc::UnboundedSender<Cmd>, String> {
        let mut slot = self.tx.lock().map_err(|_| "Remote core is unavailable.")?;
        if let Some(tx) = slot.as_ref() {
            return Ok(tx.clone());
        }
        let link = enabled_link_url().ok_or("Remote core is not configured for this build.")?;
        let hash = contract_hash().ok_or("Remote core is not configured for this build.")?;
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|_| "Remote core storage is unavailable.")?
            .join("remote-core")
            .join("directory.bin");
        let vault = FileVault::new(
            dir,
            vault::WithFallback(
                KeyringStore::new(keyring_service()),
                KeyringStore::with_account(keyring_service(), "directory-key-2"),
            ),
        );
        // Wiping the device identity must also remove the backup item (`device-identity-2`).
        let device = vault::WithFallback(
            KeyringStore::with_account(keyring_service(), "device-identity"),
            KeyringStore::with_account(keyring_service(), "device-identity-2"),
        );
        let (tx, rx) = mpsc::unbounded_channel();
        let actor = Actor::new(
            app.clone(),
            auth.clone(),
            Box::new(vault),
            Box::new(device),
            self.device.clone(),
            hash,
            link,
        );
        tauri::async_runtime::spawn(actor.run(rx));
        *slot = Some(tx.clone());
        #[cfg(debug_assertions)]
        probe::spawn(tx.clone(), auth.clone());
        Ok(tx)
    }

    fn notify(&self) {
        if let Some(tx) = self.tx.lock().ok().and_then(|slot| slot.clone()) {
            let _ = tx.send(Cmd::AuthChanged);
        }
    }
}

/// Called whenever the local account state changes (sign-in, sign-out, another user).
pub(crate) fn auth_changed(app: &tauri::AppHandle) {
    if let Some(core) = app.try_state::<RemoteCore>() {
        core.notify();
    }
}

fn keyring_service() -> String {
    use sha2::{Digest, Sha256};
    let origin = option_env!("LOMI_HOST_IDENTITY_ORIGIN").unwrap_or_default();
    let digest = Sha256::digest(origin.as_bytes());
    let tag: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
    // Ad-hoc signed debug builds get their own items: a release build cannot read an item
    // whose access list names another code signature, so a shared item locks it out.
    let build = if cfg!(debug_assertions) { ".debug" } else { "" };
    format!("dev.lomi.desktop.remote-core.directory.v1.{tag}{build}")
}

struct Actor {
    app: tauri::AppHandle,
    auth: crate::auth::AuthController,
    engine: Engine,
    vault: std::sync::mpsc::Sender<VaultJob>,
    link: String,
    subs: Vec<IpcChannel<CoreEvent>>,
    router: Router<Box<dyn Sink + Send>>,
    pump: Pump<Out>,
    clock: Instant,
    io_tx: mpsc::UnboundedSender<Io>,
    io_rx: Option<mpsc::UnboundedReceiver<Io>>,
    socket: Option<(u64, mpsc::UnboundedSender<SockCmd>)>,
    socket_gen: u64,
    /// TCP sockets of direct tunnels by tunnel handle, with the generation that owns them.
    direct: std::collections::HashMap<u32, (u64, mpsc::UnboundedSender<SockCmd>)>,
    started: bool,
    cycle: bool,
    inflight: bool,
    epoch: u64,
    attempt: usize,
    last_cycle: Option<Instant>,
    cache_requested: bool,
    wipe_inflight: bool,
    wipe_queued: bool,
    wipe_waiters: Vec<oneshot::Sender<bool>>,
    retry_at: Option<Instant>,
    wipe_retry_at: Option<Instant>,
    device_cache: DeviceCache,
}

impl Actor {
    fn new(
        app: tauri::AppHandle,
        auth: crate::auth::AuthController,
        vault: Box<dyn Vault>,
        device: Box<dyn Vault_SecretStore>,
        device_cache: DeviceCache,
        hash: &str,
        link: String,
    ) -> Self {
        use ring::rand::SecureRandom;
        let mut seed = [0u8; 8];
        let _ = ring::rand::SystemRandom::new().fill(&mut seed);
        let (io_tx, io_rx) = mpsc::unbounded_channel();
        let (vault_tx, vault_rx) = std::sync::mpsc::channel();
        let worker_io = io_tx.clone();
        std::thread::spawn(move || vault_worker(vault, device, vault_rx, worker_io));
        Self {
            app,
            auth,
            engine: Engine::new(hash, u64::from_le_bytes(seed)),
            vault: vault_tx,
            link,
            subs: Vec::new(),
            router: Router::default(),
            pump: Pump::default(),
            clock: Instant::now(),
            io_tx,
            io_rx: Some(io_rx),
            socket: None,
            socket_gen: 0,
            direct: Default::default(),
            started: false,
            cycle: false,
            inflight: false,
            epoch: 0,
            attempt: 0,
            last_cycle: None,
            cache_requested: false,
            wipe_inflight: false,
            wipe_queued: false,
            wipe_waiters: Vec::new(),
            retry_at: None,
            wipe_retry_at: None,
            device_cache,
        }
    }

    fn now(&self) -> Now {
        let wall = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(1);
        Now {
            mono_ms: self.clock.elapsed().as_millis() as u64 + 1,
            wall_ms: wall,
        }
    }

    fn instant(&self, mono_ms: u64) -> Instant {
        self.clock + Duration::from_millis(mono_ms.saturating_sub(1))
    }

    async fn run(mut self, mut cmds: mpsc::UnboundedReceiver<Cmd>) {
        let Some(mut io) = self.io_rx.take() else {
            return;
        };
        loop {
            let deadline = [
                self.engine.next_deadline().map(|ms| self.instant(ms)),
                self.retry_at,
                self.wipe_retry_at,
            ]
            .into_iter()
            .flatten()
            .min();
            let sleep = async {
                match deadline {
                    Some(at) => tokio::time::sleep_until(at.into()).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                cmd = cmds.recv() => match cmd {
                    Some(cmd) => self.command(cmd),
                    None => return,
                },
                Some(event) = io.recv() => self.io(event),
                _ = sleep => self.timer(),
            }
        }
    }

    fn timer(&mut self) {
        let at = Instant::now();
        if self.retry_at.is_some_and(|r| r <= at) {
            self.retry_at = None;
            self.attempt_session();
        }
        if self.wipe_retry_at.is_some_and(|r| r <= at) {
            self.wipe_retry_at = None;
            self.wipe_vault();
        }
        let outs = self.engine.tick(self.now());
        self.apply(outs);
    }

    fn command(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::Subscribe(channel) => {
                let _ = channel.send(CoreEvent::State {
                    state: self.engine.state().clone(),
                });
                self.subs.push(channel);
            }
            Cmd::Start { expected_account } => {
                self.engine.set_expected_account(expected_account);
                if !self.started {
                    self.started = true;
                    self.load_cache();
                }
                if matches!(
                    self.engine.state().status,
                    Status::Idle | Status::SignedOut | Status::LinkDown | Status::Cached
                ) {
                    self.user_session();
                }
            }
            Cmd::AuthChanged => self.auth_changed(),
            Cmd::Names(hints) => {
                let outs = self.engine.set_names(&hints, self.now());
                self.apply(outs);
            }
            Cmd::Renew => self.user_session(),
            Cmd::Authorized => {
                self.last_cycle = None;
                if self.cycle {
                    // A cycle waiting out a backoff must not delay the first real session.
                    if !self.inflight {
                        self.retry_at = None;
                        self.attempt_session();
                    }
                } else {
                    self.user_session();
                }
            }
            Cmd::Wipe(reply) => {
                self.wipe(Status::SignedOut);
                self.wipe_waiters.push(reply);
            }
            Cmd::Ids(reply) => {
                let _ = reply.send(self.engine.ids().cloned());
            }
            Cmd::TunnelOpen {
                host_id,
                device,
                seed,
                sink,
                reply,
            } => {
                let mut random = zeroize::Zeroizing::new([0u8; 32]);
                {
                    use ring::rand::SecureRandom;
                    let _ = ring::rand::SystemRandom::new().fill(&mut random[..]);
                }
                let now = self.now();
                #[cfg(debug_assertions)]
                probe::note(|| "tunnel-open-cmd".to_owned());
                let network = network_label(local_address());
                let _ = reply.send(
                    match self
                        .engine
                        .open_tunnel(&host_id, &network, &device, &seed, &random, now)
                    {
                        Ok((tunnel, outs)) => {
                            // Registered first: the handshake events are in `outs`.
                            self.router.add(tunnel, sink);
                            self.apply(outs);
                            Ok(tunnel)
                        }
                        Err(code) => Err(code),
                    },
                );
            }
            Cmd::TunnelOp {
                tunnel,
                op,
                args,
                bytes,
                reply,
            } => {
                let now = self.now();
                #[cfg(debug_assertions)]
                probe::note(|| {
                    format!(
                        "op {op} len={} input={}",
                        bytes.len(),
                        bytes.windows(14).any(|w| w == b"terminal.input")
                    )
                });
                let _ = reply.send(
                    match self.engine.tunnel_op(tunnel, &op, args, &bytes, now) {
                        Ok((stream, outs)) => {
                            self.apply(outs);
                            Ok(stream)
                        }
                        Err(code) => Err(code),
                    },
                );
            }
            #[cfg(debug_assertions)]
            Cmd::FirstHost(reply) => {
                let _ = reply.send(self.engine.state().hosts.first().map(|h| h.id.clone()));
            }
            Cmd::PairCodeNew {
                device_fp,
                viewer_host_fp,
                reply,
            } => {
                let _ = reply.send(self.engine.pair_code_new(
                    &device_fp,
                    viewer_host_fp.as_deref(),
                    self.now(),
                ));
            }
            Cmd::PairCodeCancel(reply) => {
                let _ = reply.send(self.engine.pair_code_cancel());
            }
            Cmd::TrustPair {
                pair_id,
                epoch,
                host_fp,
                check,
            } => {
                let outs = self.engine.trust_pair(
                    &pair_id,
                    &epoch,
                    host_fp.as_deref(),
                    check.as_deref(),
                    self.now(),
                );
                self.apply(outs);
            }
            Cmd::PairState(reply) => {
                let _ = reply.send(self.engine.state().pair.clone());
            }
        }
    }

    fn auth_changed(&mut self) {
        if !self.started {
            return;
        }
        match self.auth.remote_core_identity() {
            CoreIdentity::SignedOut => self.wipe(Status::SignedOut),
            CoreIdentity::User(user) => {
                if self.engine.ids().is_some_and(|ids| ids.user != user) {
                    self.wipe(Status::Idle);
                }
                if !self.cache_requested {
                    self.load_cache();
                }
                if matches!(self.engine.state().status, Status::Idle | Status::SignedOut) {
                    self.request_session(None);
                }
            }
            CoreIdentity::Unknown => {}
        }
    }

    /// Asks the vault worker for the directory of the signed-in user; a signed-out device
    /// has its leftovers wiped. Repeated when the identity first becomes known.
    fn load_cache(&mut self) {
        match self.auth.remote_core_identity() {
            CoreIdentity::User(user) => {
                self.cache_requested = true;
                let _ = self.vault.send(VaultJob::Load(user));
            }
            CoreIdentity::SignedOut => {
                self.cache_requested = true;
                self.wipe_vault();
            }
            CoreIdentity::Unknown => {}
        }
    }

    fn wipe(&mut self, status: Status) {
        self.epoch += 1;
        self.inflight = false;
        self.cycle = false;
        self.retry_at = None;
        self.last_cycle = None;
        self.cache_requested = false;
        let outs = self.engine.wipe(status, self.now());
        self.apply(outs);
    }

    fn wipe_vault(&mut self) {
        // Sign-out, revoke and every other wipe: the keychain item goes, so must the seed in memory.
        let cache = self.device_cache.clone();
        tauri::async_runtime::spawn(async move { clear_device(&cache).await });
        self.wipe_retry_at = None;
        if self.wipe_inflight {
            self.wipe_queued = true;
        } else {
            self.wipe_inflight = true;
            let _ = self.vault.send(VaultJob::Wipe);
        }
    }

    fn vault_event(&mut self, event: VaultEvent) {
        match event {
            VaultEvent::Loaded(Ok(Some((ids, dir)))) => {
                // Signed out or another user while the key was being read: show nothing.
                let current = matches!(
                    self.auth.remote_core_identity(),
                    CoreIdentity::User(ref user) if *user == ids.user
                );
                if current {
                    let outs = self.engine.load_cache(dir, ids, self.now());
                    self.apply(outs);
                } else {
                    self.wipe_vault();
                }
            }
            VaultEvent::Loaded(Ok(None)) => {}
            // Unreadable store: never keep what cannot be read.
            VaultEvent::Loaded(Err(())) => self.wipe_vault(),
            VaultEvent::Wiped(ok) => {
                self.wipe_inflight = false;
                if ok && self.wipe_queued {
                    self.wipe_queued = false;
                    return self.wipe_vault();
                }
                self.wipe_queued = false;
                for waiter in self.wipe_waiters.drain(..) {
                    let _ = waiter.send(ok);
                }
                if !ok {
                    // Something may remain (keychain locked): never leave it, retry.
                    self.wipe_retry_at = Some(Instant::now() + WIPE_RETRY);
                }
            }
        }
    }

    // ---- session exchange and token renewal ----

    /// A start or renew asked by the UI: spaced like the core spaces its own renewals, so
    /// a page that keeps asking cannot hammer the server.
    fn user_session(&mut self) {
        if self
            .last_cycle
            .is_some_and(|at| at.elapsed() < USER_SESSION_INTERVAL)
        {
            return;
        }
        self.request_session(None);
    }

    /// Single flight; the core already spaces its own renewal requests.
    fn request_session(&mut self, delay: Option<Duration>) {
        if self.cycle {
            return;
        }
        self.cycle = true;
        self.last_cycle = Some(Instant::now());
        self.attempt = 0;
        let outs = self.engine.begin_exchange(self.now());
        self.apply(outs);
        match delay {
            Some(delay) => self.retry_at = Some(Instant::now() + delay),
            None => self.attempt_session(),
        }
    }

    fn attempt_session(&mut self) {
        if !self.cycle || self.inflight {
            return;
        }
        self.inflight = true;
        let (auth, body, epoch, tx) = (
            self.auth.clone(),
            self.engine.session_body(),
            self.epoch,
            self.io_tx.clone(),
        );
        tauri::async_runtime::spawn(async move {
            let result = auth
                .remote_core_session(body)
                .await
                .map(|(binding, status, bytes)| (binding.user_id, status, bytes))
                .map_err(|e| e.code);
            let _ = tx.send(Io::Session(epoch, result));
        });
    }

    fn session_done(&mut self, result: Result<(String, u16, Vec<u8>), String>) {
        self.inflight = false;
        let exchange = match result {
            Ok((user, status, body)) => {
                let (exchange, outs) = self.engine.on_session(status, &body, &user, self.now());
                self.apply(outs);
                exchange
            }
            Err(code) => match code.as_str() {
                // The account changed or is signed out: the auth change path decides what is next.
                "SESSION_CHANGED"
                | "AUTHORIZATION_REQUIRED"
                | "REMOTE_DISABLED"
                | "IDENTITY_MISMATCH" => Exchange::Final,
                _ => Exchange::Retry,
            },
        };
        if exchange == Exchange::Retry {
            let ms = RETRY_MS[self.attempt.min(RETRY_MS.len() - 1)];
            self.attempt += 1;
            self.retry_at = Some(Instant::now() + Duration::from_millis(ms));
        } else {
            self.cycle = false;
            let outs = self.engine.end_exchange(self.now());
            self.apply(outs);
        }
    }

    // ---- I/O events and actions ----

    fn io(&mut self, event: Io) {
        let now = self.now();
        let outs = match event {
            Io::Session(epoch, result) => {
                if epoch == self.epoch && self.inflight {
                    self.session_done(result);
                }
                return;
            }
            Io::Vault(event) => return self.vault_event(event),
            Io::Open(gen) if self.socket.as_ref().is_some_and(|s| s.0 == gen) => {
                self.engine.on_open(now)
            }
            Io::Message(gen, bytes) if self.socket.as_ref().is_some_and(|s| s.0 == gen) => {
                self.engine.on_message(&bytes, now)
            }
            Io::Closed(gen) if self.socket.as_ref().is_some_and(|s| s.0 == gen) => {
                self.socket = None;
                self.engine.on_close(now)
            }
            Io::DirectOpened(tunnel, gen) if self.direct_is(tunnel, gen) => {
                self.engine
                    .direct(tunnel, "tunnel.directOpened", json!({}), &[], now)
            }
            Io::DirectData(tunnel, gen, bytes) if self.direct_is(tunnel, gen) => self
                .engine
                .direct(tunnel, "tunnel.directData", json!({}), &bytes, now),
            Io::DirectClosed(tunnel, gen, reason) if self.direct_is(tunnel, gen) => {
                self.direct.remove(&tunnel);
                let args = json!({ "reason": reason });
                self.engine
                    .direct(tunnel, "tunnel.directClosed", args, &[], now)
            }
            _ => return,
        };
        self.apply(outs);
    }

    fn direct_is(&self, tunnel: u32, gen: u64) -> bool {
        self.direct.get(&tunnel).is_some_and(|d| d.0 == gen)
    }

    /// Runs actions in the order the core produced them. A callback that yields more actions
    /// (a tunnel closed because its window is gone, a token request) re-enters `apply`; those
    /// actions queue behind the ones still waiting, so a `Send` of a later nonce never overtakes
    /// an older one (the Host would fail to decrypt).
    fn apply(&mut self, outs: Vec<Out>) {
        if !self.pump.enter(outs) {
            return;
        }
        while let Some(out) = self.pump.next() {
            match out {
                Out::Connect => self.connect(),
                Out::Send(bytes) => {
                    if let Some((_, tx)) = &self.socket {
                        let _ = tx.send(SockCmd::Send(bytes));
                    }
                }
                Out::Close => {
                    if let Some((_, tx)) = self.socket.take() {
                        let _ = tx.send(SockCmd::Close);
                    }
                }
                Out::DirectConnect {
                    tunnel,
                    addr,
                    port,
                    timeout_ms,
                } => self.direct_connect(tunnel, &addr, port, timeout_ms),
                Out::Direct { tunnel, bytes } => {
                    if let Some((_, tx)) = self.direct.get(&tunnel) {
                        let _ = tx.send(SockCmd::Send(bytes));
                    }
                }
                Out::DirectClose { tunnel } => {
                    if let Some((_, tx)) = self.direct.remove(&tunnel) {
                        let _ = tx.send(SockCmd::Close);
                    }
                }
                Out::Persist => self.persist(),
                Out::WipeVault => self.wipe_vault(),
                Out::NeedToken => self.request_session(None),
                Out::NeedTokenLater(ms) => {
                    self.request_session(Some(Duration::from_millis(ms)));
                }
                Out::Tunnel(record) => {
                    #[cfg(debug_assertions)]
                    match &record {
                        engine::TunnelOut::Message { stream, bytes, .. } => {
                            probe::note(|| format!("recv stream={stream} len={}", bytes.len()));
                        }
                        engine::TunnelOut::Terminal { stream, bytes, .. } => probe::note(|| {
                            let kind = bytes
                                .get(3..7)
                                .map_or(0, |k| u32::from_le_bytes([k[0], k[1], k[2], k[3]]));
                            format!(
                                "recv terminal stream={stream} kind={kind} len={}",
                                bytes.len()
                            )
                        }),
                        engine::TunnelOut::Event { event, .. } => {
                            probe::note(|| {
                                format!(
                                    "event {} {} {}",
                                    event["type"], event["state"], event["path"]
                                )
                            });
                        }
                    }
                    // The window of this tunnel is gone: end the tunnel too.
                    if let Some(tunnel) = self.router.route(record) {
                        let now = self.now();
                        if let Ok((_, outs)) = self.engine.tunnel_op(
                            tunnel,
                            "tunnel.close",
                            serde_json::json!({}),
                            &[],
                            now,
                        ) {
                            self.apply(outs);
                        }
                    }
                }
                Out::PairCreated(result) => {
                    pairing::on_pair_created(&self.app, &self.auth, result);
                }
                Out::State(state) => self.broadcast(CoreEvent::State { state }),
                Out::Mark(name, detail) => self.broadcast(CoreEvent::Mark {
                    name,
                    detail: detail.map(|(k, v)| serde_json::json!({ k: v })),
                }),
            }
        }
    }

    fn broadcast(&mut self, event: CoreEvent) {
        self.subs
            .retain(|channel| channel.send(event.clone()).is_ok());
    }

    fn persist(&mut self) {
        if let Some((ids, dir)) = self.engine.snapshot() {
            let _ = self.vault.send(VaultJob::Persist(ids, dir));
        }
    }

    fn direct_connect(&mut self, tunnel: u32, addr: &str, port: u16, timeout_ms: u64) {
        self.socket_gen += 1;
        let gen = self.socket_gen;
        let (tx, rx) = mpsc::unbounded_channel();
        // A handle can only be asked for once; a stale socket of it is closed.
        if let Some((_, old)) = self.direct.insert(tunnel, (gen, tx)) {
            let _ = old.send(SockCmd::Close);
        }
        let addr = addr.to_owned();
        let timeout = Duration::from_millis(timeout_ms.clamp(1, 10_000));
        tauri::async_runtime::spawn(direct_task(
            tunnel,
            gen,
            (addr, port),
            timeout,
            self.io_tx.clone(),
            rx,
        ));
    }

    fn connect(&mut self) {
        self.socket_gen += 1;
        let gen = self.socket_gen;
        let (tx, rx) = mpsc::unbounded_channel();
        self.socket = Some((gen, tx));
        tauri::async_runtime::spawn(socket_task(self.link.clone(), gen, self.io_tx.clone(), rx));
    }
}

type Ws =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

#[cfg(debug_assertions)]
pub(crate) async fn dial(url: &str) -> Option<Ws> {
    // A set but unusable dev CA fails closed: no connection at all.
    let connector = crate::dev_ca::relay_connector().ok()?;
    let (ws, _) = connect_async_tls_with_config(url, None, false, connector)
        .await
        .ok()?;
    Some(ws)
}

#[cfg(not(debug_assertions))]
pub(crate) async fn dial(url: &str) -> Option<Ws> {
    connect_async(url).await.ok().map(|(ws, _)| ws)
}

async fn socket_task(
    url: String,
    gen: u64,
    io: mpsc::UnboundedSender<Io>,
    mut cmds: mpsc::UnboundedReceiver<SockCmd>,
) {
    let opened = tokio::time::timeout(Duration::from_secs(10), dial(url.as_str())).await;
    let Ok(Some(ws)) = opened else {
        let _ = io.send(Io::Closed(gen));
        return;
    };
    let _ = io.send(Io::Open(gen));
    let (mut sink, mut stream) = ws.split();
    loop {
        tokio::select! {
            cmd = cmds.recv() => match cmd {
                Some(SockCmd::Send(bytes)) => {
                    if sink.send(Message::Binary(bytes.into())).await.is_err() { break; }
                }
                // Asked by the core: it must not hear about this close.
                Some(SockCmd::Close) | None => { let _ = sink.close().await; return; }
            },
            message = stream.next() => match message {
                Some(Ok(Message::Binary(bytes))) => { let _ = io.send(Io::Message(gen, bytes.to_vec())); }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => break,
            },
        }
    }
    let _ = io.send(Io::Closed(gen));
}

/// TCP socket of one direct tunnel (`03-protokol.md` 11): plain framed bytes, Noise inside.
/// Writes happen in the order the actor queued them; reads go back as they come (the core
/// reassembles the frames).
async fn direct_task(
    tunnel: u32,
    gen: u64,
    target: (String, u16),
    timeout: Duration,
    io: mpsc::UnboundedSender<Io>,
    mut cmds: mpsc::UnboundedReceiver<SockCmd>,
) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let closed = |reason| {
        let _ = io.send(Io::DirectClosed(tunnel, gen, reason));
    };
    let Ok(ip) = target.0.parse::<std::net::IpAddr>() else {
        return closed("connectFailed");
    };
    let connected = tokio::time::timeout(
        timeout,
        tokio::net::TcpStream::connect(std::net::SocketAddr::new(ip, target.1)),
    )
    .await;
    let Ok(Ok(mut stream)) = connected else {
        return closed("connectFailed");
    };
    let _ = stream.set_nodelay(true);
    let _ = io.send(Io::DirectOpened(tunnel, gen));
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        tokio::select! {
            cmd = cmds.recv() => match cmd {
                Some(SockCmd::Send(bytes)) => {
                    if stream.write_all(&bytes).await.is_err() {
                        return closed("socketError");
                    }
                }
                // Asked by the core: it must not hear about this close.
                Some(SockCmd::Close) | None => { let _ = stream.shutdown().await; return; }
            },
            read = stream.read(&mut buf) => match read {
                Ok(0) => return closed("socketClosed"),
                Ok(n) => { let _ = io.send(Io::DirectData(tunnel, gen, buf[..n].to_vec())); }
                Err(_) => return closed("socketError"),
            },
        }
    }
}

/// Source address of the default route (a UDP `connect` sends nothing).
fn local_address() -> Option<std::net::IpAddr> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    socket.local_addr().ok().map(|a| a.ip())
}

/// Stable label of the network this device is on, for the core's path memory: the /24 (IPv4)
/// or /64 (IPv6) of the default route's source address, hashed. shortcut: the prefix length is
/// a guess (no interface list), so a /16 LAN looks like several networks; upgrade with the real mask.
fn network_label(ip: Option<std::net::IpAddr>) -> String {
    use sha2::{Digest, Sha256};
    let prefix = match ip {
        Some(std::net::IpAddr::V4(v4)) => {
            let o = v4.octets();
            format!("v4/{}.{}.{}", o[0], o[1], o[2])
        }
        Some(std::net::IpAddr::V6(v6)) => {
            let s = v6.segments();
            format!("v6/{:x}:{:x}:{:x}:{:x}", s[0], s[1], s[2], s[3])
        }
        None => "none".to_owned(),
    };
    let digest = Sha256::digest(prefix.as_bytes());
    let tag: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
    format!("net-{tag}")
}

// ---- commands ----

fn trusted(window: &Window, webview: &Webview) -> Result<(), String> {
    crate::shared_host::trusted_full_window(window, webview)?;
    crate::desktop_runtime::require_remote_client()
}

/// Subscribes this window to the core state and starts the core. `false`: the core is not
/// configured in this build and the UI keeps the inventory path.
#[tauri::command]
pub(crate) fn remote_core_start(
    window: Window,
    webview: Webview,
    app: tauri::AppHandle,
    core: State<'_, RemoteCore>,
    auth: State<'_, crate::auth::AuthController>,
    expected_account: Option<String>,
    events: IpcChannel<CoreEvent>,
) -> Result<bool, String> {
    trusted(&window, &webview)?;
    if enabled_link_url().is_none() {
        return Ok(false);
    }
    let tx = core.sender(&app, &auth)?;
    let _ = tx.send(Cmd::Subscribe(events));
    let _ = tx.send(Cmd::Start { expected_account });
    Ok(true)
}

#[tauri::command]
pub(crate) fn remote_core_names(
    window: Window,
    webview: Webview,
    core: State<'_, RemoteCore>,
    hosts: Vec<NameHint>,
) -> Result<(), String> {
    trusted(&window, &webview)?;
    let hints: Vec<NameHint> = hosts
        .into_iter()
        .take(MAX_NAME_HINTS)
        .map(|mut h| {
            h.name = h.name.filter(|n| n.len() <= MAX_NAME_BYTES);
            h.workspaces.truncate(MAX_NAME_HINTS);
            for w in &mut h.workspaces {
                w.name = w.name.take().filter(|n| n.len() <= MAX_NAME_BYTES);
            }
            h
        })
        .collect();
    if let Some(tx) = core.tx.lock().ok().and_then(|s| s.clone()) {
        let _ = tx.send(Cmd::Names(hints));
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn remote_core_renew(
    window: Window,
    webview: Webview,
    core: State<'_, RemoteCore>,
) -> Result<(), String> {
    trusted(&window, &webview)?;
    if let Some(tx) = core.tx.lock().ok().and_then(|s| s.clone()) {
        let _ = tx.send(Cmd::Renew);
    }
    Ok(())
}

/// Logout or revoke from the UI: link closed, directory wiped, key destroyed.
#[tauri::command]
pub(crate) async fn remote_core_wipe(
    window: Window,
    webview: Webview,
    core: State<'_, RemoteCore>,
) -> Result<(), String> {
    trusted(&window, &webview)?;
    let tx = core.tx.lock().ok().and_then(|s| s.clone());
    let Some(tx) = tx else { return Ok(()) };
    let (reply, done) = oneshot::channel();
    tx.send(Cmd::Wipe(reply))
        .map_err(|_| "Remote core is unavailable.")?;
    match tokio::time::timeout(WIPE_CONFIRM, done).await {
        Ok(Ok(true)) => Ok(()),
        _ => Err("The Remote directory could not be fully erased yet.".into()),
    }
}

/// Authorizes this desktop session for Remote (`POST /remote/consumer-authorizations`);
/// until then the session exchange answers 401 and the core stays signed out.
#[tauri::command]
pub(crate) async fn remote_core_authorize(
    window: Window,
    webview: Webview,
    core: State<'_, RemoteCore>,
    auth: State<'_, crate::auth::AuthController>,
) -> Result<(), String> {
    trusted(&window, &webview)?;
    match auth
        .remote_core_post("/remote/consumer-authorizations", b"{}".to_vec())
        .await
    {
        Ok((_, 200, _)) => {
            if let Some(tx) = core.tx.lock().ok().and_then(|s| s.clone()) {
                let _ = tx.send(Cmd::Authorized);
            }
            Ok(())
        }
        Ok((_, status, _)) => Err(format!("AUTHORIZE_{status}")),
        Err(e) => Err(e.code),
    }
}

// ---- tunnel commands (plan-1.0 P3c) ----

impl remote_client::DeviceHttp for crate::auth::AuthController {
    async fn post(
        &self,
        path: &str,
        body: &serde_json::Value,
    ) -> Result<(u16, serde_json::Value), String> {
        let bytes = serde_json::to_vec(body).map_err(|_| "DEVICE_REQUEST".to_owned())?;
        let (_, status, answer) = self
            .remote_core_post(path, bytes)
            .await
            .map_err(|e| e.code)?;
        Ok((status, serde_json::from_slice(&answer).unwrap_or_default()))
    }
}

fn valid_uuid(text: &str) -> bool {
    text.len() == 36
        && text
            .bytes()
            .all(|b| b == b'-' || b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

async fn ask<T>(
    tx: &mpsc::UnboundedSender<Cmd>,
    make: impl FnOnce(oneshot::Sender<T>) -> Cmd,
) -> Result<T, String> {
    let (reply, answer) = oneshot::channel();
    tx.send(make(reply))
        .map_err(|_| "Remote core is unavailable.".to_owned())?;
    answer
        .await
        .map_err(|_| "Remote core is unavailable.".to_owned())
}

/// This install's registered device identity for `ids`, cached so a reconnect never reads
/// the keychain again.
async fn registered_device(
    core: &RemoteCore,
    auth: &crate::auth::AuthController,
    ids: &Ids,
) -> Result<(DeviceInfo, zeroize::Zeroizing<Vec<u8>>), String> {
    let mut cache = core.device.lock().await;
    if let Some(c) = cache
        .as_ref()
        .filter(|c| c.account == ids.account && c.device == ids.device)
    {
        return Ok((c.info.clone(), c.seed.clone()));
    }
    let store = KeyringStore::with_account(keyring_service(), "device-identity");
    let fallback = KeyringStore::with_account(keyring_service(), "device-identity-2");
    let (info, seed) = remote_client::ensure_device_or_fallback(
        &store,
        &fallback,
        auth,
        &ids.account,
        &ids.device,
    )
    .await?;
    *cache = Some(CachedDevice {
        account: ids.account.clone(),
        device: ids.device.clone(),
        info: info.clone(),
        seed: seed.clone(),
    });
    Ok((info, seed))
}

/// Opens the device tunnel to a Host (registering this install's device first). Frames of
/// the tunnel arrive on `events` as raw bytes (see `remote_client::frame`); returns the
/// tunnel handle. The core must be started (`remote_core_start`) and its link ready.
#[tauri::command]
pub(crate) async fn remote_client_open(
    window: Window,
    webview: Webview,
    app: tauri::AppHandle,
    core: State<'_, RemoteCore>,
    auth: State<'_, crate::auth::AuthController>,
    host_id: String,
    events: IpcChannel<InvokeResponseBody>,
) -> Result<u32, String> {
    trusted(&window, &webview)?;
    if !valid_uuid(&host_id) {
        return Err("INVALID_HOST".into());
    }
    let tx = core.sender(&app, &auth)?;
    let ids = ask(&tx, Cmd::Ids)
        .await?
        .ok_or("DEVICE_UNAVAILABLE".to_owned())?;
    let (device, seed) = registered_device(&core, &auth, &ids).await?;
    ask(&tx, |reply| Cmd::TunnelOpen {
        host_id,
        device,
        seed,
        sink: Box::new(TunnelSink(events)),
        reply,
    })
    .await?
}

/// `tunnel.openStream`, `tunnel.closeStream`, `tunnel.close`, `tunnel.cursors`. Answers the
/// stream id of an opened stream.
#[tauri::command]
pub(crate) async fn remote_client_op(
    window: Window,
    webview: Webview,
    core: State<'_, RemoteCore>,
    tunnel: u32,
    op: String,
    args: Option<serde_json::Value>,
) -> Result<Option<u32>, String> {
    trusted(&window, &webview)?;
    if op == "tunnel.send" {
        return Err("tunnel.send takes a raw body".into());
    }
    tunnel_op(&core, tunnel, op, args.unwrap_or_default(), Vec::new()).await
}

/// One logical message on a stream: the raw request body, with `tunnel` and `stream` headers.
/// A `message` header (JSON) makes it a terminal client message: the core encodes it
/// (`terminal.encode`), the body being the input bytes.
#[tauri::command]
pub(crate) async fn remote_client_send(
    window: Window,
    webview: Webview,
    core: State<'_, RemoteCore>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    trusted(&window, &webview)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("A raw body is required.".into());
    };
    let number = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<u32>().ok())
            .ok_or_else(|| "INVALID_STREAM".to_owned())
    };
    let (tunnel, stream) = (number("tunnel")?, number("stream")?);
    let wire = match request.headers().get("message") {
        Some(m) => {
            let message: serde_json::Value =
                serde_json::from_slice(m.as_bytes()).map_err(|_| "INVALID_MESSAGE".to_owned())?;
            bridge::call(0, "terminal.encode", &message, bytes)?
        }
        None => bytes.clone(),
    };
    tunnel_op(
        &core,
        tunnel,
        "tunnel.send".into(),
        serde_json::json!({ "stream": stream }),
        wire,
    )
    .await
    .map(|_| ())
}

async fn tunnel_op(
    core: &RemoteCore,
    tunnel: u32,
    op: String,
    args: serde_json::Value,
    bytes: Vec<u8>,
) -> Result<Option<u32>, String> {
    let tx = core
        .tx
        .lock()
        .ok()
        .and_then(|s| s.clone())
        .ok_or("TUNNEL_CLOSED".to_owned())?;
    ask(&tx, |reply| Cmd::TunnelOp {
        tunnel,
        op,
        args,
        bytes,
        reply,
    })
    .await?
}

/// One message of the Host's `directory` stream (postcard) as the JSON the core decodes it to.
#[tauri::command]
pub(crate) fn remote_client_directory_decode(
    window: Window,
    webview: Webview,
    request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
    trusted(&window, &webview)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("A raw body is required.".into());
    };
    bridge::json_call(0, "directory.decodeMessage", &serde_json::json!({}), bytes)
}

/// Trust on first use is gone (pairing.md §3): a Host key comes only from a verified pair.
/// Kept so an older UI build fails cleanly.
#[tauri::command]
pub(crate) fn remote_client_accept_host_key(
    window: Window,
    webview: Webview,
    _host_id: String,
    _fingerprint: String,
) -> Result<(), String> {
    trusted(&window, &webview)?;
    Err("PAIR_REQUIRED".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Regression for audit D3-5: the wipe job removes the backup device identity item too.
    #[test]
    fn a_wipe_deletes_the_backup_device_identity_as_well() {
        use vault::tests::MemSecrets;
        let (primary, backup) = (MemSecrets::default(), MemSecrets::default());
        *primary.value.lock().unwrap() = Some("a".into());
        *backup.value.lock().unwrap() = Some("b".into());
        let path = std::env::temp_dir()
            .join(format!("lomi-wipe-test-{}", std::process::id()))
            .join("directory.bin");
        let vault = FileVault::new(path, MemSecrets::default());
        let (jobs, rx) = std::sync::mpsc::channel();
        let (io, mut events) = mpsc::unbounded_channel();
        jobs.send(VaultJob::Wipe).unwrap();
        drop(jobs);
        vault_worker(
            Box::new(vault),
            Box::new(vault::WithFallback(primary.clone(), backup.clone())),
            rx,
            io,
        );
        assert!(matches!(
            events.try_recv(),
            Ok(Io::Vault(VaultEvent::Wiped(true)))
        ));
        assert!(primary.value.lock().unwrap().is_none());
        assert!(backup.value.lock().unwrap().is_none());
    }

    #[tokio::test]
    async fn clearing_the_device_cache_drops_the_seed() {
        let cache: DeviceCache = Default::default();
        *cache.lock().await = Some(CachedDevice {
            account: "a".into(),
            device: "d".into(),
            info: DeviceInfo {
                account: "a".into(),
                bundle: serde_json::Value::Null,
                auth_epoch: 1,
            },
            seed: zeroize::Zeroizing::new(vec![7u8; 32]),
        });
        clear_device(&cache).await;
        assert!(cache.lock().await.is_none());
    }

    #[test]
    fn contract_hash_must_be_lowercase_hex_of_64() {
        assert!(valid_hash(&"a".repeat(64)));
        assert!(!valid_hash(&"A".repeat(64)));
        assert!(!valid_hash(&"a".repeat(63)));
        assert!(!valid_hash(""));
    }

    #[test]
    fn link_url_reuses_the_relay_origin_with_the_device_path() {
        assert_eq!(
            link_url("wss://relay.lomi.dev/relay").as_deref(),
            Some("wss://relay.lomi.dev/relay")
        );
        assert_eq!(
            link_url("wss://127.0.0.1:9443/relay?x=1").as_deref(),
            Some("wss://127.0.0.1:9443/relay")
        );
        assert!(link_url("https://relay.lomi.dev/relay").is_none());
        assert!(link_url("ws://relay.lomi.dev/relay").is_none());
        assert!(link_url("not a url").is_none());
    }

    #[test]
    fn network_label_is_stable_per_subnet_and_fits_the_core_limit() {
        let ip = |s: &str| Some(s.parse::<std::net::IpAddr>().unwrap());
        let a = network_label(ip("192.168.1.68"));
        assert_eq!(a, network_label(ip("192.168.1.20")));
        assert_ne!(a, network_label(ip("192.168.2.68")));
        assert_ne!(a, network_label(ip("fd00:1:2:3::5")));
        assert!(a.len() <= 64 && network_label(None).len() <= 64);
    }
    fn socket_events(
        target: (String, u16),
    ) -> (mpsc::UnboundedSender<SockCmd>, mpsc::UnboundedReceiver<Io>) {
        let (io_tx, io_rx) = mpsc::unbounded_channel();
        let (tx, rx) = mpsc::unbounded_channel();
        tauri::async_runtime::spawn(direct_task(3, 1, target, Duration::from_secs(2), io_tx, rx));
        (tx, io_rx)
    }

    #[test]
    fn a_direct_socket_writes_in_order_reads_whatever_comes_and_reports_its_end() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        tauri::async_runtime::block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let (tx, mut events) = socket_events(("127.0.0.1".into(), port));
            let (mut peer, _) = listener.accept().await.unwrap();
            assert!(matches!(events.recv().await, Some(Io::DirectOpened(3, 1))));
            for n in 0..50u8 {
                tx.send(SockCmd::Send(vec![n; 3])).unwrap();
            }
            let mut got = vec![0u8; 150];
            peer.read_exact(&mut got).await.unwrap();
            assert!((0..50u8).all(|n| got[n as usize * 3..][..3] == [n; 3]));
            peer.write_all(b"hi").await.unwrap();
            drop(peer);
            let mut read = Vec::new();
            loop {
                match events.recv().await {
                    Some(Io::DirectData(3, 1, bytes)) => read.extend(bytes),
                    Some(Io::DirectClosed(3, 1, reason)) => {
                        assert_eq!((read.as_slice(), reason), (&b"hi"[..], "socketClosed"));
                        break;
                    }
                    other => panic!("unexpected {:?}", other.is_some()),
                }
            }
        });
    }

    #[test]
    fn a_direct_socket_that_cannot_connect_or_is_closed_by_the_core_says_so_once() {
        tauri::async_runtime::block_on(async {
            let port = {
                let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
                l.local_addr().unwrap().port()
            };
            let (_tx, mut events) = socket_events(("127.0.0.1".into(), port));
            assert!(matches!(
                events.recv().await,
                Some(Io::DirectClosed(3, 1, "connectFailed"))
            ));
            let (_tx, mut events) = socket_events(("not-an-ip".into(), 1));
            assert!(matches!(
                events.recv().await,
                Some(Io::DirectClosed(3, 1, "connectFailed"))
            ));

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let (tx, mut events) = socket_events(("127.0.0.1".into(), port));
            let _peer = listener.accept().await.unwrap();
            assert!(matches!(events.recv().await, Some(Io::DirectOpened(3, 1))));
            tx.send(SockCmd::Close).unwrap();
            // A close the core asked for is not reported back.
            assert!(events.recv().await.is_none());
        });
    }
}
