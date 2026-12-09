//! Sans-I/O glue between the shared Remote core (`lomi-remote-core`) and the desktop.
//! The engine owns the link, the Host directory and the device tunnels, all as handles of
//! the core's bridge (the one boundary web and mobile use too), and answers every input
//! with a list of [`Out`] actions; sockets, timers, HTTP and the keychain stay in the
//! driver (`mod.rs`). It mirrors the web client (`remote-web/src/core/host.ts` and
//! `client.ts`): list from device memory first, then the session response, then the link;
//! the list is "fresh" only while the link is ready and recently heard from, and a link
//! that stays unconfirmed for [`DEGRADED_AFTER_MS`] re-enables the old inventory path.

use super::bridge::{self, Rec};
use lomi_remote_core::link::Now;
use lomi_remote_core::session::{self, DeviceState, RelayToken, SessionError, SessionOutcome};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// The core closes a link that is silent this long; freshness uses the same bound.
pub const SILENCE_MS: u64 = 8_000;
/// Not fresh for 2 x silence: the UI falls back to the inventory reads until the link recovers.
pub const DEGRADED_AFTER_MS: u64 = 2 * SILENCE_MS;
/// Link token renewal: ask this long before expiry (never before half its life) and never
/// twice within the minimum interval. Both are enforced by the core.
pub const REFRESH_LEAD_MS: u64 = 60_000;
pub const MIN_REFRESH_INTERVAL_MS: u64 = 30_000;
/// Backoff for a link that stopped without an automatic retry (relay rejected the token).
pub const RETRY_MS: [u64; 5] = [1_000, 2_000, 5_000, 10_000, 30_000];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    Idle,
    Cached,
    Session,
    LinkReady,
    LinkDown,
    UpdateRequired,
    SignedOut,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceView {
    pub id: String,
    pub name: Option<String>,
    pub epoch: String,
    /// Chat sessions the Host's directory stream reported (metadata only), as the core snapshot has them.
    pub chats: Vec<Value>,
    /// Terminals the same directory message reported (title and last activity), cached like the chats.
    pub terminals: Vec<Value>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostView {
    pub id: String,
    pub name: Option<String>,
    pub online: bool,
    pub access_epoch: String,
    pub runtime_generation: String,
    /// The server reports another Host key than the pinned one (trust on first use).
    pub pin_mismatch: bool,
    /// The pinned key and, while mismatched, the server's new one (first 16 bytes, eight hex groups).
    pub pin_fingerprint: Option<String>,
    pub pending_fingerprint: Option<String>,
    pub workspaces: Vec<WorkspaceView>,
}

/// What the UI renders; the same fields as the web `CoreState`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreState {
    pub status: Status,
    pub hosts: Vec<HostView>,
    pub from_memory: bool,
    pub refreshing: bool,
    /// Presence is vouched for by a live link; false while the link is down or stale.
    pub fresh: bool,
    pub degraded: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    /// The verified pair the directory holds (pairing.md §3), with the partner Host key pinned.
    pub pair: Option<PairView>,
}

/// `directory.snapshot` `pair` (the Host key itself stays in the core).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairView {
    pub pair_id: String,
    pub epoch: String,
    pub partner_name: Option<String>,
    pub partner_kind: Option<String>,
    pub host_id: Option<String>,
}

impl CoreState {
    fn idle() -> Self {
        Self {
            status: Status::Idle,
            hosts: Vec::new(),
            from_memory: false,
            refreshing: false,
            fresh: false,
            degraded: false,
            account_id: None,
            pair: None,
        }
    }
}

/// Whose directory this is: Remote account, device and the local desktop user it is bound to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ids {
    pub account: String,
    pub device: String,
    pub user: String,
}

/// What a tunnel of this device produces for the UI.
#[derive(Debug, PartialEq)]
pub enum TunnelOut {
    /// `tunnelState`, `controlPending`, `streamStarted`, ... (JSON with `tunnel`).
    Event { tunnel: u32, event: Value },
    /// One complete logical message of a stream.
    Message {
        tunnel: u32,
        stream: u32,
        bytes: Vec<u8>,
    },
    /// A message of a terminal stream, decoded by `terminal.decode`: three pad bytes, the
    /// u32 words, then the text blob (no status byte).
    Terminal {
        tunnel: u32,
        stream: u32,
        bytes: Vec<u8>,
    },
}

/// An action for the driver.
#[derive(Debug, PartialEq)]
pub enum Out {
    Connect,
    Send(Vec<u8>),
    Close,
    /// Seal the directory and store it.
    Persist,
    /// Destroy the key and the stored blob.
    WipeVault,
    /// Fetch a new link token now (single flight; the core already spaced the request).
    NeedToken,
    /// The link stopped without an automatic retry: fetch a new token after this many ms.
    NeedTokenLater(u64),
    State(CoreState),
    /// `pair.created` applied: the outcome of `directory.applyPairCreated` (`paired`, `retry` or
    /// `failed`) or its error code.
    PairCreated(Result<Value, String>),
    Mark(&'static str, Option<(&'static str, u64)>),
    Tunnel(TunnelOut),
    /// Open a TCP socket for a direct tunnel; report `directOpened`/`directClosed` for it.
    DirectConnect {
        tunnel: u32,
        addr: String,
        port: u16,
        timeout_ms: u64,
    },
    /// Framed bytes for the socket of a direct tunnel; written in the order they arrive here.
    Direct {
        tunnel: u32,
        bytes: Vec<u8>,
    },
    /// The core is done with the socket of this tunnel (no `directClosed` goes back).
    DirectClose {
        tunnel: u32,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub enum Exchange {
    Done,
    Retry,
    Final,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Effect {
    Unchanged,
    Changed,
    Revoked,
    PairRevoked,
}

/// The registered device identity a tunnel is made with (the seed travels apart).
#[derive(Clone, Debug)]
pub struct DeviceInfo {
    /// Dashed UUID, as in the session response.
    pub account: String,
    /// Serde JSON of the public `SignedBundle`.
    pub bundle: Value,
    pub auth_epoch: u64,
}

/// `hello.resume` holds at most one entry per open stream (16).
const MAX_RESUME: usize = 16;

/// Operations of a tunnel the UI may ask for (`tunnel.new` and `tunnel.start` are the engine's own).
const TUNNEL_OPS: [&str; 5] = [
    "tunnel.send",
    "tunnel.openStream",
    "tunnel.closeStream",
    "tunnel.close",
    "tunnel.cursors",
];

pub fn core_id(uuid: &str) -> String {
    uuid.replace('-', "").to_lowercase()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// One race (relay tunnel plus direct ones) behind the handle the UI knows as its tunnel.
struct RaceInfo {
    host: String,
    members: Vec<u32>,
    /// The members that run over a TCP socket.
    direct: Vec<u32>,
    winner: Option<u32>,
}

pub struct Engine {
    link: u32,
    dir: Option<u32>,
    /// Race handles: the UI's tunnel ids.
    tunnels: Vec<u32>,
    races: std::collections::HashMap<u32, RaceInfo>,
    member_race: std::collections::HashMap<u32, u32>,
    /// Races whose winner closed (or that all failed): freed once the record list is done.
    dead: Vec<u32>,
    /// Host id to the stream cursors of its last tunnel that ended unasked (`hello.resume`).
    resume: std::collections::HashMap<String, Vec<Value>>,
    /// Streams this device opened as `terminal`: their messages are decoded here.
    terminals: std::collections::HashSet<(u32, u32)>,
    /// Streams the Host opened as `directory` and the Host each tunnel belongs to: their
    /// messages go into the directory (`directory.applyHostDirectory`) before the UI sees them.
    directories: std::collections::HashSet<(u32, u32)>,
    tunnel_hosts: std::collections::HashMap<u32, String>,
    /// Host bundles of the session response and `inventory.changed` (the pin holds only the hash).
    bundles: BTreeMap<String, Value>,
    /// The verified pair of the account whose directory was wiped last, for the next directory of
    /// that account (audit H3-2): a logout must not give the server a new first contact. Kept in
    /// memory only; the sealed directory and its key are destroyed with the wipe.
    kept_pair: Option<(String, Value)>,
    ids: Option<Ids>,
    expected_account: Option<String>,
    state: CoreState,
    emitted: Option<CoreState>,
    unfresh_since: Option<u64>,
    touched: bool,
    stopped_retries: usize,
    contract_hash: String,
}

impl Drop for Engine {
    fn drop(&mut self) {
        for t in self.tunnels.drain(..) {
            bridge::free(t);
        }
        if let Some(d) = self.dir.take() {
            bridge::free(d);
        }
        bridge::free(self.link);
    }
}

impl Engine {
    pub fn new(contract_hash: &str, seed: u64) -> Self {
        let args = json!({
            "contractHash": contract_hash,
            // The core takes safe integers only.
            "seed": seed & ((1 << 53) - 1),
            "silenceMs": SILENCE_MS,
            "refreshLeadMs": REFRESH_LEAD_MS,
            "minRefreshIntervalMs": MIN_REFRESH_INTERVAL_MS,
        });
        Self {
            link: bridge::new_handle("link.new", &args, &[]).unwrap_or(0),
            dir: None,
            tunnels: Vec::new(),
            races: Default::default(),
            member_race: Default::default(),
            dead: Vec::new(),
            resume: Default::default(),
            terminals: Default::default(),
            directories: Default::default(),
            tunnel_hosts: Default::default(),
            bundles: BTreeMap::new(),
            kept_pair: None,
            ids: None,
            expected_account: None,
            state: CoreState::idle(),
            emitted: None,
            unfresh_since: None,
            touched: false,
            stopped_retries: 0,
            contract_hash: contract_hash.to_owned(),
        }
    }

    pub fn state(&self) -> &CoreState {
        &self.state
    }

    pub fn ids(&self) -> Option<&Ids> {
        self.ids.as_ref()
    }

    pub fn set_expected_account(&mut self, account: Option<String>) {
        self.expected_account = account;
    }

    /// Body of `POST /remote/session`; the desktop bearer goes in the header, never here.
    pub fn session_body(&self) -> Vec<u8> {
        session::session_request(&self.contract_hash, &session::Credential::Cookie).body
    }

    /// The directory handle to seal; sealing never blocks the actor.
    pub fn snapshot(&self) -> Option<(Ids, u32)> {
        Some((self.ids.clone()?, self.dir?))
    }

    fn dir_json(&self, op: &str, args: Value, payload: &[u8]) -> Option<Value> {
        bridge::json_call(self.dir?, op, &args, payload).ok()
    }

    fn effect(&self, op: &str, args: Value, payload: &[u8]) -> Option<Result<Effect, ()>> {
        let dir = self.dir?;
        Some(
            bridge::json_call(dir, op, &args, payload)
                .map_err(|_| ())
                .and_then(|v| match v["effect"].as_str() {
                    Some("unchanged") => Ok(Effect::Unchanged),
                    Some("changed") => Ok(Effect::Changed),
                    Some("revoked") => Ok(Effect::Revoked),
                    Some("pairRevoked") => Ok(Effect::PairRevoked),
                    _ => Err(()),
                }),
        )
    }

    /// Shows the directory (a core handle) read from device memory before any network.
    pub fn load_cache(&mut self, dir: u32, ids: Ids, now: Now) -> Vec<Out> {
        let mut out = Vec::new();
        if self.dir.is_some() {
            // The session answer won the race; the cache is older than what is shown.
            bridge::free(dir);
            return out;
        }
        if self.account_mismatch(&ids.account) {
            // The page expects another account: the remembered list is not shown.
            bridge::free(dir);
            out.push(Out::WipeVault);
            return out;
        }
        self.state.account_id = Some(ids.account.clone());
        self.dir = Some(dir);
        self.ids = Some(ids);
        self.sync_hosts();
        self.state.status = Status::Cached;
        self.state.from_memory = true;
        self.touched = true;
        out.push(Out::Mark(
            "core-list-cached",
            Some(("hosts", self.state.hosts.len() as u64)),
        ));
        self.finish(now, &mut out);
        out
    }

    pub fn begin_exchange(&mut self, now: Now) -> Vec<Out> {
        let mut out = Vec::new();
        self.touched = true;
        self.state.refreshing = true;
        self.finish(now, &mut out);
        out
    }

    pub fn end_exchange(&mut self, now: Now) -> Vec<Out> {
        let mut out = Vec::new();
        self.state.refreshing = false;
        self.finish(now, &mut out);
        out
    }

    /// One answer of `POST /remote/session` (any status). `user` is the local desktop user
    /// that sent the request.
    pub fn on_session(
        &mut self,
        status: u16,
        body: &[u8],
        user: &str,
        now: Now,
    ) -> (Exchange, Vec<Out>) {
        let mut out = vec![Out::Mark(
            "session-response",
            Some(("status", status.into())),
        )];
        let result = match session::parse_session_response(status, body) {
            Err(SessionError::Unauthorized) => {
                self.wipe_into(Status::SignedOut, now, &mut out);
                Exchange::Final
            }
            Err(SessionError::UpdateRequired) => {
                self.state.status = Status::UpdateRequired;
                Exchange::Final
            }
            Err(SessionError::OutcomeUnknown) => Exchange::Retry,
            Err(e) if e.is_retryable() => Exchange::Retry,
            Err(_) => Exchange::Final,
            // Desktop sends no refresh credential, so a degraded answer is not expected; retry.
            Ok(SessionOutcome::Degraded { .. }) => Exchange::Retry,
            Ok(SessionOutcome::Full(r)) => self.apply_full(*r, body, user, now, &mut out),
        };
        self.finish(now, &mut out);
        (result, out)
    }

    fn apply_full(
        &mut self,
        r: session::SessionResponse,
        body: &[u8],
        user: &str,
        now: Now,
        out: &mut Vec<Out>,
    ) -> Exchange {
        let device = match &r.device {
            DeviceState::Revoked => {
                self.wipe_into(Status::SignedOut, now, out);
                return Exchange::Final;
            }
            DeviceState::Registered { device_id } => device_id.clone(),
            DeviceState::Unregistered => "unregistered".to_owned(),
        };
        let account = r.account.id.clone();
        if self.account_mismatch(&account) {
            // The bearer belongs to another account than the page believes: keep nothing.
            self.wipe_into(Status::SignedOut, now, out);
            return Exchange::Final;
        }
        let same = self
            .ids
            .as_ref()
            .is_some_and(|i| i.account == account && i.device == device && i.user == user);
        if self.dir.is_some() && !same {
            // Another account, device or desktop user: old link, directory and key go first.
            self.wipe_into(Status::Idle, now, out);
        }
        if self.dir.is_none() {
            let mut args = json!({ "accountId": account, "deviceId": device });
            if let Some((_, pair)) = self.kept_pair.as_ref().filter(|(kept, _)| *kept == account) {
                args["pair"] = pair.clone();
            }
            let Ok(dir) = bridge::new_handle("directory.new", &args, &[]) else {
                return Exchange::Final;
            };
            self.dir = Some(dir);
            self.ids = Some(Ids {
                account: account.clone(),
                device,
                user: user.to_owned(),
            });
        }
        match self.effect("directory.applySession", json!({}), body) {
            Some(Ok(Effect::Unchanged)) => {}
            Some(Ok(Effect::Changed | Effect::PairRevoked)) => out.push(Out::Persist),
            _ => {
                // Revoked or a response that does not fit this directory: forget it.
                self.wipe_into(Status::SignedOut, now, out);
                return Exchange::Final;
            }
        }
        if let Ok(v) = serde_json::from_slice::<Value>(body) {
            self.note_bundles(&v["hosts"]);
        }
        self.sync_hosts();
        self.state.account_id = Some(account);
        self.state.from_memory = false;
        if self.state.status != Status::LinkReady {
            self.state.status = Status::Session;
        }
        self.supply_token(r.relay, now, out);
        Exchange::Done
    }

    fn note_bundles(&mut self, hosts: &Value) {
        for h in hosts.as_array().into_iter().flatten() {
            if let (Some(id), Some(b)) = (h["hostId"].as_str(), h.get("hostBundle")) {
                if b.is_object() {
                    self.bundles.insert(id.to_owned(), b.clone());
                }
            }
        }
    }

    fn account_mismatch(&self, account: &str) -> bool {
        self.expected_account
            .as_deref()
            .is_some_and(|e| !e.eq_ignore_ascii_case(account))
    }

    fn supply_token(&mut self, token: RelayToken, now: Now, out: &mut Vec<Out>) {
        let args = json!({ "token": token.token, "expiresAt": token.expires_at });
        let ready = bridge::json_call(self.link, "link.isReady", &json!({}), &[])
            .map(|v| v["ready"] == true)
            .unwrap_or(false);
        // A refused refresh is not turned into a reconnect: the core asks again after
        // its minimum interval, or the link ends and reconnects by itself.
        let op = if ready {
            "link.refreshToken"
        } else {
            "link.start"
        };
        let _ = self.run_link(op, args, &[], now, out);
    }

    // ---- link ----

    /// Runs one link or tunnel operation and turns its records into actions.
    fn run_link(
        &mut self,
        handle_op: &str,
        args: Value,
        payload: &[u8],
        now: Now,
        out: &mut Vec<Out>,
    ) -> Result<(), bridge::Fail> {
        self.run_on(self.link, handle_op, args, payload, now, out)
    }

    fn run_on(
        &mut self,
        handle: u32,
        op: &str,
        args: Value,
        payload: &[u8],
        now: Now,
        out: &mut Vec<Out>,
    ) -> Result<(), bridge::Fail> {
        let data = bridge::call(handle, op, &bridge::timed(args, now), payload)?;
        self.records(&data, now, out);
        Ok(())
    }

    fn records(&mut self, data: &[u8], now: Now, out: &mut Vec<Out>) {
        for rec in bridge::records(data) {
            match rec {
                Rec::Connect => out.push(Out::Connect),
                Rec::Send(bytes) => out.push(Out::Send(bytes)),
                Rec::Close => out.push(Out::Close),
                Rec::Direct { tunnel, bytes } => out.push(Out::Direct { tunnel, bytes }),
                Rec::Message {
                    tunnel,
                    stream,
                    bytes,
                } => {
                    let tunnel = self.public(tunnel);
                    if self.directories.contains(&(tunnel, stream)) {
                        self.note_directory(tunnel, &bytes, out);
                    }
                    out.push(Out::Tunnel(
                        match self
                            .terminals
                            .contains(&(tunnel, stream))
                            .then(|| bridge::call(0, "terminal.decode", &json!({}), &bytes))
                        {
                            Some(Ok(bytes)) => TunnelOut::Terminal {
                                tunnel,
                                stream,
                                bytes,
                            },
                            _ => TunnelOut::Message {
                                tunnel,
                                stream,
                                bytes,
                            },
                        },
                    ))
                }
                Rec::Event(event) => self.event(event, now, out),
            }
        }
        for race in std::mem::take(&mut self.dead) {
            self.release(race, out);
        }
    }

    /// The UI's tunnel id of a member tunnel (the race handle); other handles stay as they are.
    fn public(&self, member: u32) -> u32 {
        self.member_race.get(&member).copied().unwrap_or(member)
    }

    fn event(&mut self, mut event: Value, now: Now, out: &mut Vec<Out>) {
        let member = event["tunnel"].as_u64().map(|t| t as u32);
        match (event["type"].as_str().unwrap_or_default(), member) {
            ("directConnect", Some(tunnel)) => out.push(Out::DirectConnect {
                tunnel,
                addr: event["addr"].as_str().unwrap_or_default().to_owned(),
                port: event["port"].as_u64().unwrap_or(0) as u16,
                timeout_ms: event["timeoutMs"].as_u64().unwrap_or(0),
            }),
            ("directClose", Some(tunnel)) => out.push(Out::DirectClose { tunnel }),
            ("raceState", _) => self.race_state(&event, out),
            // The sealed directory carries the remembered path: store it.
            ("pathRemembered", _) => out.push(Out::Persist),
            ("pathLost", _) => self.path_lost(&event),
            ("pathFailed", _) => {}
            (_, Some(t)) => {
                event["tunnel"] = json!(self.public(t));
                self.tunnel_event(self.public(t), event, now, out);
            }
            _ => self.link_event(&event, now, out),
        }
    }

    /// What the UI learns about the race: the path of the winner (`direct` or `relay`).
    fn race_state(&mut self, event: &Value, out: &mut Vec<Out>) {
        let Some(race) = event["race"].as_u64().map(|r| r as u32) else {
            return;
        };
        let Some(info) = self.races.get_mut(&race) else {
            return;
        };
        if event["state"] == "won" {
            info.winner = event["tunnel"].as_u64().map(|t| t as u32);
        }
        let shown = json!({
            "type": "raceState", "state": event["state"], "path": event["path"],
            "host": info.host, "tunnel": race,
        });
        out.push(Out::Tunnel(TunnelOut::Event {
            tunnel: race,
            event: shown,
        }));
    }

    /// The winner closed unasked: its cursors seed `hello.resume` of the replacement tunnel.
    fn path_lost(&mut self, event: &Value) {
        let race = event["race"].as_u64().map(|r| r as u32);
        let Some(host) = race
            .and_then(|r| self.races.get(&r))
            .map(|r| r.host.clone())
        else {
            return;
        };
        let resume = event["cursors"]
            .as_array()
            .into_iter()
            .flatten()
            .take(MAX_RESUME)
            .map(|c| json!({ "kind": c["kind"], "cursor": c["cursor"] }))
            .collect();
        self.resume.insert(host, resume);
    }

    /// Frees a race with its members and tells the driver to drop their sockets.
    fn release(&mut self, race: u32, out: &mut Vec<Out>) {
        let Some(info) = self.races.remove(&race) else {
            return;
        };
        for t in info.direct {
            out.push(Out::DirectClose { tunnel: t });
        }
        for t in info.members {
            self.member_race.remove(&t);
        }
        bridge::free(race);
    }

    fn tunnel_event(&mut self, tunnel: u32, mut event: Value, now: Now, out: &mut Vec<Out>) {
        localize_deadline(&mut event, now);
        let stream = event["stream"].as_u64().unwrap_or(0) as u32;
        if event["type"] == "streamOpened" && event["kind"] == "directory" {
            self.directories.insert((tunnel, stream));
        }
        if matches!(event["type"].as_str(), Some("streamClosed" | "streamReset")) {
            self.terminals.remove(&(tunnel, stream));
            self.directories.remove(&(tunnel, stream));
        }
        if event["type"] == "tunnelState" && event["state"] == "closed" {
            // A closed tunnel stays closed: its handle goes after this report.
            self.tunnels.retain(|t| *t != tunnel);
            self.terminals.retain(|(t, _)| *t != tunnel);
            self.directories.retain(|(t, _)| *t != tunnel);
            if let Some(host) = self.tunnel_hosts.remove(&tunnel) {
                if event["reason"] == "requested" {
                    self.resume.remove(&host);
                }
            }
            self.dead.push(tunnel);
        }
        out.push(Out::Tunnel(TunnelOut::Event { tunnel, event }));
    }

    /// One Host `directory` message into the device memory, so the sessions list shows chats
    /// before any tunnel. A message the core refuses changes nothing; the view still gets it.
    fn note_directory(&mut self, tunnel: u32, bytes: &[u8], out: &mut Vec<Out>) {
        let Some(host) = self.tunnel_hosts.get(&tunnel) else {
            return;
        };
        let args = json!({ "hostId": host });
        if self
            .dir_json("directory.applyHostDirectory", args, bytes)
            .is_some_and(|v| v["changed"] == true)
        {
            self.sync_hosts();
            out.push(Out::Persist);
        }
    }

    pub fn on_open(&mut self, now: Now) -> Vec<Out> {
        self.link_call("link.onOpen", &[], now)
    }

    pub fn on_close(&mut self, now: Now) -> Vec<Out> {
        self.link_call("link.onClose", &[], now)
    }

    pub fn on_message(&mut self, bytes: &[u8], now: Now) -> Vec<Out> {
        self.link_call("link.onMessage", bytes, now)
    }

    pub fn tick(&mut self, now: Now) -> Vec<Out> {
        self.link_call("link.tick", &[], now)
    }

    fn link_call(&mut self, op: &str, payload: &[u8], now: Now) -> Vec<Out> {
        let mut out = Vec::new();
        let _ = self.run_link(op, json!({}), payload, now, &mut out);
        self.finish(now, &mut out);
        out
    }

    /// Earliest monotonic time at which `tick` has work (the link's and its tunnels').
    pub fn next_deadline(&self) -> Option<u64> {
        let degrade = self
            .unfresh_since
            .filter(|_| !self.state.degraded)
            .map(|since| since + DEGRADED_AFTER_MS);
        let link = bridge::json_call(self.link, "link.nextDeadline", &json!({}), &[])
            .ok()
            .and_then(|v| v["deadline"].as_u64());
        [link, degrade].into_iter().flatten().min()
    }

    fn link_event(&mut self, event: &Value, now: Now, out: &mut Vec<Out>) {
        match event["type"].as_str().unwrap_or_default() {
            "ready" => {
                let effect = self.effect(
                    "directory.applyReadyState",
                    json!({ "state": event["state"] }),
                    &[],
                );
                if self.merge(effect, now, out) {
                    self.stopped_retries = 0;
                    self.state.status = Status::LinkReady;
                    out.push(Out::Mark("link-ready", None));
                }
            }
            "server" if event["name"] == "pair.created" => {
                self.apply_pair_created(&event["data"], now, out);
            }
            "server" => {
                if event["name"] == "inventory.changed" {
                    self.note_bundles(&event["data"]["hosts"]);
                }
                let effect = self.effect(
                    "directory.applyEvent",
                    json!({ "name": event["name"], "data": event["data"] }),
                    &[],
                );
                // A malformed event never takes the link down.
                self.merge(effect, now, out);
            }
            "tokenRefreshNeeded" | "tokenNeeded" | "tokenRefreshFailed" => out.push(Out::NeedToken),
            "stopped" => match event["reason"].as_str() {
                Some("updateRequired") => self.state.status = Status::UpdateRequired,
                Some("requested") => {}
                _ => {
                    self.link_down();
                    let ms = RETRY_MS[self.stopped_retries.min(RETRY_MS.len() - 1)];
                    self.stopped_retries += 1;
                    out.push(Out::NeedTokenLater(ms));
                }
            },
            "disconnected" => self.link_down(),
            _ => {}
        }
    }

    /// Applies a directory merge. Returns false when the directory was revoked and wiped.
    fn merge(&mut self, effect: Option<Result<Effect, ()>>, now: Now, out: &mut Vec<Out>) -> bool {
        match effect {
            Some(Ok(Effect::Revoked)) => {
                self.wipe_into(Status::SignedOut, now, out);
                false
            }
            Some(Ok(Effect::Changed | Effect::PairRevoked)) => {
                self.sync_hosts();
                self.state.from_memory = false;
                out.push(Out::Persist);
                true
            }
            _ => true,
        }
    }

    fn link_down(&mut self) {
        if !matches!(
            self.state.status,
            Status::SignedOut | Status::UpdateRequired
        ) {
            self.state.status = Status::LinkDown;
        }
    }

    // ---- tunnels ----

    /// Opens a tunnel to `host_id` on the ready link: a race between the relay and the Host's
    /// direct endpoints, answered with the race handle. The Host key is the directory's pin
    /// (trust on first use), never the server's current value. `network` labels the network
    /// this device is on, so the core remembers which path worked there.
    pub fn open_tunnel(
        &mut self,
        host_id: &str,
        network: &str,
        device: &DeviceInfo,
        seed: &[u8],
        random: &[u8; 32],
        now: Now,
    ) -> Result<(u32, Vec<Out>), bridge::Fail> {
        let fail = |c: &str| Err(c.to_owned());
        let ready = bridge::json_call(self.link, "link.isReady", &json!({}), &[])
            .map(|v| v["ready"] == true)
            .unwrap_or(false);
        let Some(dir) = self.dir.filter(|_| ready) else {
            return fail("LINK_NOT_READY");
        };
        let pin = bridge::json_call(dir, "directory.hostPin", &json!({ "hostId": host_id }), &[])?;
        if pin["mismatch"] == true {
            return fail("HOST_KEY_CHANGED");
        }
        let Some(fingerprint) = pin["fingerprint"].as_str() else {
            return fail("HOST_NOT_PINNED");
        };
        let host = self.state.hosts.iter().find(|h| h.id == host_id);
        let (Some(bundle), Some(host)) = (self.bundles.get(host_id), host) else {
            return fail("HOST_UNKNOWN");
        };
        let num = |s: &str| {
            s.parse::<u64>()
                .ok()
                .filter(|n| *n < (1 << 53))
                .unwrap_or(0)
        };
        let args = json!({
            "link": self.link, "directory": dir, "network": network,
            "deviceBundle": device.bundle, "hostBundle": bundle,
            "hostFingerprint": fingerprint,
            "contractHash": self.contract_hash,
            "accountId": core_id(&device.account), "hostId": core_id(host_id),
            "hello": {
                "deviceName": "Lomi Desktop", "deviceKind": "desktop",
                "authEpoch": device.auth_epoch,
                "hostAccessEpoch": num(&host.access_epoch),
                "runtimeGeneration": num(&host.runtime_generation),
                "resume": self.resume.get(host_id).cloned().unwrap_or_default(),
                "sendDirectory": true,
            },
        });
        let made = bridge::json_call(0, "race.new", &args, seed)?;
        let handle = |v: &Value| v.as_u64().and_then(|h| u32::try_from(h).ok());
        let (Some(tunnel), Some(relay)) = (handle(&made["handle"]), handle(&made["relay"])) else {
            return fail("failed");
        };
        let direct: Vec<u32> = made["direct"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|d| handle(&d["tunnel"]))
            .collect();
        let mut members = direct.clone();
        members.push(relay);
        for m in &members {
            self.member_race.insert(*m, tunnel);
        }
        self.races.insert(
            tunnel,
            RaceInfo {
                host: host_id.to_owned(),
                members,
                direct,
                winner: None,
            },
        );
        self.tunnels.push(tunnel);
        self.tunnel_hosts.insert(tunnel, host_id.to_owned());
        let mut out = Vec::new();
        let started = self.run_on(
            tunnel,
            "race.start",
            json!({ "random": hex(random) }),
            &[],
            now,
            &mut out,
        );
        if let Err(code) = started {
            self.tunnels.retain(|t| *t != tunnel);
            self.tunnel_hosts.remove(&tunnel);
            self.directories.retain(|(t, _)| *t != tunnel);
            self.release(tunnel, &mut out);
            return Err(code);
        }
        self.finish(now, &mut out);
        Ok((tunnel, out))
    }

    /// One operation of an open tunnel. `openStream` answers the new stream id.
    pub fn tunnel_op(
        &mut self,
        tunnel: u32,
        op: &str,
        args: Value,
        payload: &[u8],
        now: Now,
    ) -> Result<(Option<u32>, Vec<Out>), bridge::Fail> {
        if !TUNNEL_OPS.contains(&op) || !self.tunnels.contains(&tunnel) {
            return Err("TUNNEL_CLOSED".to_owned());
        }
        let mut out = Vec::new();
        let terminal = op == "tunnel.openStream" && args["kind"] == "terminal";
        // Closing goes through the race, which also stops members that have not won yet.
        let (target, op) = match (op, self.races.get(&tunnel).and_then(|r| r.winner)) {
            ("tunnel.close", _) => (tunnel, "race.close"),
            (_, Some(winner)) => (winner, op),
            _ => return Err("TUNNEL_CLOSED".to_owned()),
        };
        self.run_on(target, op, args, payload, now, &mut out)?;
        let stream = out.iter().find_map(|o| match o {
            Out::Tunnel(TunnelOut::Event { event, .. }) if event["type"] == "streamStarted" => {
                event["stream"].as_u64().map(|s| s as u32)
            }
            _ => None,
        });
        if let Some(stream) = stream.filter(|_| terminal) {
            self.terminals.insert((tunnel, stream));
        }
        self.finish(now, &mut out);
        Ok((stream, out))
    }

    /// The driver's socket of a direct tunnel connected, delivered bytes, or ended. A tunnel the
    /// core already dropped answers `badHandle`, which is ignored.
    pub fn direct(
        &mut self,
        tunnel: u32,
        op: &str,
        args: Value,
        bytes: &[u8],
        now: Now,
    ) -> Vec<Out> {
        let mut out = Vec::new();
        let _ = self.run_on(tunnel, op, args, bytes, now, &mut out);
        self.finish(now, &mut out);
        out
    }

    /// Viewer: a fresh pairing code held by the core for 10 minutes. The answer carries the
    /// `POST /remote/pair/codes` body (`request`), the code to show and `expiresAt`.
    pub fn pair_code_new(
        &self,
        device_fp: &str,
        viewer_host_fp: Option<&str>,
        name: &str,
        host_id: Option<&str>,
        now: Now,
    ) -> Result<Value, String> {
        let dir = self.dir.ok_or_else(|| "REMOTE_NOT_READY".to_owned())?;
        let args = json!({
            "deviceFingerprint": device_fp,
            "viewerHostFingerprint": viewer_host_fp,
            "name": name,
            "hostId": host_id,
            "nowMs": now.wall_ms,
        });
        bridge::json_call(dir, "directory.pairCodeNew", &args, &[])
    }

    /// Wipes the held code; `true` when there was one (the caller deletes it on the server).
    pub fn pair_code_cancel(&self) -> bool {
        self.dir_json("directory.pairCodeCancel", json!({}), &[])
            .is_some_and(|v| v["cancelled"] == true)
    }

    /// The relay's `pair.created` for this viewer device: the core verifies `hostConfirm` with the
    /// held code and pins the sharer's Host. The caller makes the HTTP call the outcome names;
    /// `Err("proofMismatch")` means it deletes the pair. A stale event (`ignored`) is dropped.
    fn apply_pair_created(&mut self, data: &Value, now: Now, out: &mut Vec<Out>) {
        let args = json!({ "data": data, "nowMs": now.wall_ms });
        let result = match self.dir {
            Some(dir) => bridge::json_call(dir, "directory.applyPairCreated", &args, &[]),
            None => Err("REMOTE_NOT_READY".to_owned()),
        };
        match &result {
            Ok(v) if v["outcome"] == "ignored" => return,
            Ok(v) if v["outcome"] == "paired" => {
                self.sync_hosts();
                out.push(Out::Persist);
            }
            _ => {}
        }
        out.push(Out::PairCreated(result));
    }

    /// Desktop Host verified the pair (`pair.changed`): hands its partner Host key to the core.
    pub fn trust_pair(
        &mut self,
        pair_id: &str,
        epoch: &str,
        host_fp: Option<&str>,
        now: Now,
    ) -> Vec<Out> {
        let mut out = Vec::new();
        let args = json!({ "pairId": pair_id, "epoch": epoch, "hostFingerprint": host_fp });
        let effect = self.effect("directory.trustPair", args, &[]);
        self.merge(effect, now, &mut out);
        self.finish(now, &mut out);
        out
    }

    // ---- names, wipe ----

    /// Names learned from the inventory path (the server has none).
    pub fn set_names(&mut self, hosts: &[NameHint], now: Now) -> Vec<Out> {
        let mut out = Vec::new();
        if self.dir.is_none() {
            return out;
        }
        let mut changed = false;
        let mut set = |this: &Self, op: &str, args: Value| {
            changed |= this
                .dir_json(op, args, &[])
                .is_some_and(|v| v["changed"] == true);
        };
        for host in hosts {
            if let Some(name) = &host.name {
                set(
                    self,
                    "directory.setHostName",
                    json!({ "hostId": host.host_id, "name": name }),
                );
            }
            for w in &host.workspaces {
                if let Some(name) = &w.name {
                    set(
                        self,
                        "directory.setWorkspaceName",
                        json!({ "hostId": host.host_id, "workspaceId": w.workspace_id, "name": name }),
                    );
                }
            }
        }
        if changed {
            self.sync_hosts();
            out.push(Out::Persist);
        }
        self.finish(now, &mut out);
        out
    }

    /// Logout, revoke, account change or lock: link closed, directory wiped, key destroyed.
    pub fn wipe(&mut self, status: Status, now: Now) -> Vec<Out> {
        let mut out = Vec::new();
        self.wipe_into(status, now, &mut out);
        self.finish(now, &mut out);
        out
    }

    fn wipe_into(&mut self, status: Status, now: Now, out: &mut Vec<Out>) {
        let _ = self.run_link("link.stop", json!({}), &[], now, out);
        // Tunnels the stop did not already report closed are gone with the link.
        self.tunnel_hosts.clear();
        self.directories.clear();
        for t in std::mem::take(&mut self.tunnels) {
            out.push(Out::Tunnel(TunnelOut::Event {
                tunnel: t,
                event: json!({ "type": "tunnelState", "state": "closed", "reason": "requested", "tunnel": t }),
            }));
            self.release(t, out);
        }
        self.resume.clear();
        if let Some(dir) = self.dir.take() {
            let kept = bridge::json_call(dir, "directory.wipe", &json!({}), &[])
                .ok()
                .map(|v| v["pair"].clone())
                .filter(|p| !p.is_null());
            if let (Some(pair), Some(ids)) = (kept, &self.ids) {
                self.kept_pair = Some((ids.account.clone(), pair));
            }
            bridge::free(dir);
        }
        self.bundles.clear();
        self.ids = None;
        self.state = CoreState::idle();
        self.state.status = status;
        self.unfresh_since = None;
        self.touched = false;
        out.push(Out::WipeVault);
    }

    // ---- state ----

    fn sync_hosts(&mut self) {
        let snapshot = self.dir_json("directory.snapshot", json!({}), &[]);
        let text = |v: &Value| v.as_str().map(str::to_owned);
        self.state.pair = snapshot
            .as_ref()
            .map(|s| &s["pair"])
            .filter(|p| p.is_object())
            .map(|p| PairView {
                pair_id: text(&p["pairId"]).unwrap_or_default(),
                epoch: text(&p["epoch"]).unwrap_or_default(),
                partner_name: text(&p["partnerName"]),
                partner_kind: text(&p["partnerKind"]),
                host_id: text(&p["hostId"]),
            });
        self.state.hosts = snapshot
            .as_ref()
            .and_then(|s| s["hosts"].as_array())
            .map(|hosts| {
                hosts
                    .iter()
                    .map(|h| HostView {
                        id: text(&h["id"]).unwrap_or_default(),
                        name: text(&h["name"]),
                        online: h["online"] == true,
                        access_epoch: text(&h["accessEpoch"]).unwrap_or_default(),
                        runtime_generation: text(&h["runtimeGeneration"]).unwrap_or_default(),
                        pin_mismatch: h["pinMismatch"] == true,
                        pin_fingerprint: text(&h["pinFingerprint"]),
                        pending_fingerprint: text(&h["pendingFingerprint"]),
                        workspaces: h["workspaces"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(|w| WorkspaceView {
                                id: text(&w["id"]).unwrap_or_default(),
                                name: text(&w["name"]),
                                epoch: text(&w["epoch"]).unwrap_or_default(),
                                chats: w["chats"].as_array().cloned().unwrap_or_default(),
                                terminals: w["terminals"].as_array().cloned().unwrap_or_default(),
                            })
                            .collect(),
                    })
                    .collect()
            })
            .unwrap_or_default();
    }

    /// Recomputes freshness and the fallback flag, and reports a changed state.
    fn finish(&mut self, now: Now, out: &mut Vec<Out>) {
        let ready = bridge::json_call(self.link, "link.isReady", &json!({}), &[])
            .map(|v| v["ready"] == true)
            .unwrap_or(false);
        let last = bridge::json_call(self.link, "link.lastServerFrame", &json!({}), &[])
            .ok()
            .and_then(|v| v["monoMs"].as_u64());
        self.state.fresh =
            ready && last.is_some_and(|m| now.mono_ms.saturating_sub(m) <= SILENCE_MS);
        let needs_fallback = !self.state.fresh
            && !matches!(
                self.state.status,
                Status::SignedOut | Status::UpdateRequired
            );
        if needs_fallback && self.touched {
            let since = *self.unfresh_since.get_or_insert(now.mono_ms);
            self.state.degraded = now.mono_ms.saturating_sub(since) >= DEGRADED_AFTER_MS;
        } else {
            self.unfresh_since = None;
            self.state.degraded = false;
        }
        if self.emitted.as_ref() != Some(&self.state) {
            self.emitted = Some(self.state.clone());
            out.push(Out::State(self.state.clone()));
        }
    }
}

/// Names carried by an inventory read, for the core to remember.
#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NameHint {
    pub host_id: String,
    pub name: Option<String>,
    #[serde(default)]
    pub workspaces: Vec<WorkspaceNameHint>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceNameHint {
    pub workspace_id: String,
    pub name: Option<String>,
}

/// The core's `deadline` is on its own monotonic clock, which the webview cannot compare with
/// `performance.now()`. Adds `deadlineIn`, the milliseconds left, for the UI to rebase.
fn localize_deadline(event: &mut Value, now: Now) {
    if let Some(deadline) = event["deadline"].as_u64() {
        event["deadlineIn"] = deadline.saturating_sub(now.mono_ms).into();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lomi_remote_core::frame::{self, Frame, Role};
    use serde_json::{json, Value};

    const HASH: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const TOKEN: &str = "aaaaaaaaaaaaaaaaaaaaaaaa";
    const HOST: &str = "11111111-1111-4111-8111-111111111111";
    const WS: &str = "22222222-2222-4222-8222-222222222222";
    const EPOCH: &str = "33333333-3333-4333-8333-333333333333";
    const PAIR: &str = "44444444-4444-4444-8444-444444444444";

    fn host_fp() -> String {
        "a".repeat(64)
    }

    /// An engine whose `acc-1` directory starts with a pair verified for `HOST`'s key.
    fn paired(seed: u64) -> Engine {
        let mut e = Engine::new(HASH, seed);
        e.kept_pair = Some(("acc-1".into(), pair_json()));
        e
    }

    fn pair_json() -> Value {
        json!({ "pairId": PAIR, "epoch": "1", "hostFingerprint": host_fp(), "hostId": HOST })
    }

    fn at(ms: u64) -> Now {
        Now {
            mono_ms: ms,
            wall_ms: 1_000_000 + ms,
        }
    }

    fn session_body(account: &str, device: &str, online: bool) -> Vec<u8> {
        let workspaces = if online {
            json!([{ "workspaceId": WS, "workspaceEpoch": EPOCH }])
        } else {
            json!([])
        };
        serde_json::to_vec(&json!({
            "account": { "id": account },
            "sessionExpiresAt": 9_000_000_000_000u64,
            "relay": { "token": TOKEN, "expiresAt": 1_000_000 + 300_000 },
            "pair": { "pairId": PAIR, "epoch": "1", "you": 2,
                      "partner": { "slot": 1, "kind": "host", "name": "woro-server" } },
            "hosts": [{ "hostId": HOST, "online": online, "accessEpoch": "1",
                        "runtimeGeneration": "1", "workspaces": workspaces,
                        "hostFingerprint": host_fp() }],
            "device": { "state": "registered", "deviceId": device },
        }))
        .unwrap()
    }

    fn ready_frame(expires_at: u64) -> Vec<u8> {
        let state = json!({ "hosts": [{ "hostId": HOST, "online": true, "accessEpoch": "1",
            "runtimeGeneration": "1" }] });
        frame::encode_frame(
            &Frame::ReadyOk {
                role: Role::Device,
                expires_at,
                state: state.as_object().unwrap().clone(),
            },
            frame::MAX_FRAME_BYTES,
        )
        .unwrap()
    }

    fn event_frame(name: &str, data: Value) -> Vec<u8> {
        frame::encode_frame(
            &Frame::Event {
                name: name.into(),
                data: data.as_object().unwrap().clone(),
            },
            frame::MAX_FRAME_BYTES,
        )
        .unwrap()
    }

    fn new_dir(account: &str, device: &str) -> u32 {
        bridge::new_handle(
            "directory.new",
            &json!({ "accountId": account, "deviceId": device, "pair": pair_json() }),
            &[],
        )
        .unwrap()
    }

    fn has(out: &[Out], wanted: &Out) -> bool {
        out.iter().any(|o| o == wanted)
    }

    fn last_state(out: &[Out]) -> Option<&CoreState> {
        out.iter().rev().find_map(|o| match o {
            Out::State(s) => Some(s),
            _ => None,
        })
    }

    /// Session answered, socket opened, READY received at `t`.
    fn connected(user: &str) -> Engine {
        connect(paired(7), user)
    }

    fn connect(mut e: Engine, user: &str) -> Engine {
        e.begin_exchange(at(0));
        let (exchange, out) =
            e.on_session(200, &session_body("acc-1", "dev-1", true), user, at(10));
        assert_eq!(exchange, Exchange::Done);
        assert!(has(&out, &Out::Connect));
        e.on_open(at(20));
        let out = e.on_message(&ready_frame(1_000_000 + 300_000), at(30));
        assert!(has(&out, &Out::Mark("link-ready", None)));
        e
    }

    #[test]
    fn list_comes_from_memory_then_session_then_link_with_timing_marks() {
        let cached = new_dir("acc-1", "dev-1");
        bridge::call(
            cached,
            "directory.applySession",
            &json!({}),
            &session_body("acc-1", "dev-1", true),
        )
        .unwrap();

        let mut e = paired(1);
        let ids = Ids {
            account: "acc-1".into(),
            device: "dev-1".into(),
            user: "u1".into(),
        };
        let out = e.load_cache(cached, ids, at(0));
        assert_eq!(out[0], Out::Mark("core-list-cached", Some(("hosts", 1))));
        let s = last_state(&out).unwrap();
        assert_eq!(
            (s.status, s.from_memory, s.fresh),
            (Status::Cached, true, false)
        );
        assert_eq!(s.hosts.len(), 1);

        e.begin_exchange(at(5));
        let (_, out) = e.on_session(200, &session_body("acc-1", "dev-1", true), "u1", at(10));
        assert_eq!(out[0], Out::Mark("session-response", Some(("status", 200))));
        let s = last_state(&out).unwrap();
        assert_eq!(
            (s.status, s.from_memory, s.fresh),
            (Status::Session, false, false)
        );

        e.on_open(at(20));
        let out = e.on_message(&ready_frame(1_300_000), at(30));
        let s = last_state(&out).unwrap();
        assert_eq!(
            (s.status, s.fresh, s.degraded),
            (Status::LinkReady, true, false)
        );
    }

    #[test]
    fn code_deadlines_are_given_as_time_left() {
        let mut ev = json!({"type": "controlPending", "code": "1", "deadline": 130_000});
        localize_deadline(&mut ev, at(10_000));
        assert_eq!(ev["deadlineIn"], 120_000);
        let mut late = json!({"type": "controlPending", "deadline": 5});
        localize_deadline(&mut late, at(10_000));
        assert_eq!(late["deadlineIn"], 0);
        let mut none = json!({"type": "tunnelState", "state": "open"});
        localize_deadline(&mut none, at(10_000));
        assert!(none.get("deadlineIn").is_none());
    }

    #[test]
    fn unfresh_link_falls_back_after_sixteen_seconds_and_recovers() {
        let mut e = connected("u1");
        // No frame for 8 s: the core closes the stale link; the list is no longer fresh.
        let out = e.tick(at(30 + SILENCE_MS + 1));
        assert!(has(&out, &Out::Close));
        let s = last_state(&out).unwrap();
        assert!(!s.fresh && !s.degraded && s.status == Status::LinkDown);
        // Still not confirmed 16 s after the first unfresh moment: fall back to polling.
        let deadline = e.next_deadline().unwrap();
        let out = e.tick(at(deadline.max(30 + SILENCE_MS + 1 + DEGRADED_AFTER_MS)));
        assert!(last_state(&out).unwrap().degraded);
        // A reconnect that reaches READY is fresh again and clears the fallback.
        let mut now = 100_000;
        let mut out = e.tick(at(now));
        while !has(&out, &Out::Connect) {
            now += 1_000;
            out = e.tick(at(now));
        }
        e.on_open(at(now));
        let out = e.on_message(&ready_frame(1_300_000), at(now + 1));
        let s = last_state(&out).unwrap();
        assert!(s.fresh && !s.degraded);
    }

    #[test]
    fn token_is_renewed_before_expiry_without_dropping_the_link() {
        let mut e = connected("u1");
        // Expiry at wall 1_300_000 (mono 300_000): lead 60 s -> refresh asked at mono 240_000+.
        let at_lead = 300_000 - REFRESH_LEAD_MS;
        assert!(e.next_deadline().is_some());
        let mut now = 30;
        let mut asked = false;
        while now <= at_lead + 1_000 && !asked {
            // keep the link alive like authority.fresh does
            e.on_message(
                &event_frame(
                    "presence",
                    json!({"hostId": HOST, "online": true,
                "accessEpoch": "1", "runtimeGeneration": "1"}),
                ),
                at(now),
            );
            now += 2_000;
            asked = has(&e.tick(at(now)), &Out::NeedToken);
        }
        assert!(asked, "TokenRefreshNeeded must surface as NeedToken");
        // The renewal answer reaches the ready link as token.update, not as a reconnect.
        let (exchange, out) =
            e.on_session(200, &session_body("acc-1", "dev-1", true), "u1", at(now));
        assert_eq!(exchange, Exchange::Done);
        assert!(out.iter().any(|o| matches!(o, Out::Send(_))));
        assert!(!has(&out, &Out::Connect) && !has(&out, &Out::Close));
    }

    #[test]
    fn revoked_event_and_revoked_device_wipe_everything() {
        let mut e = connected("u1");
        let out = e.on_message(&event_frame("revoked", json!({})), at(40));
        assert!(has(&out, &Out::WipeVault) && has(&out, &Out::Close));
        let s = last_state(&out).unwrap();
        assert_eq!(
            (s.status, s.hosts.len(), s.account_id.clone()),
            (Status::SignedOut, 0, None)
        );
        assert!(e.ids().is_none() && e.snapshot().is_none());

        let mut e = paired(2);
        let mut body: Value =
            serde_json::from_slice(&session_body("acc-1", "dev-1", true)).unwrap();
        body["device"] = json!({ "state": "revoked" });
        let (exchange, out) = e.on_session(200, &serde_json::to_vec(&body).unwrap(), "u1", at(1));
        assert_eq!(exchange, Exchange::Final);
        assert!(has(&out, &Out::WipeVault));
    }

    #[test]
    fn unauthorized_wipes_and_update_required_keeps_the_directory() {
        let mut e = connected("u1");
        let (exchange, out) = e.on_session(401, b"", "u1", at(50));
        assert_eq!(exchange, Exchange::Final);
        assert!(has(&out, &Out::WipeVault));

        let mut e = connected("u1");
        let body = br#"{"code":"UPDATE_REQUIRED"}"#;
        let (exchange, out) = e.on_session(409, body, "u1", at(50));
        assert_eq!(exchange, Exchange::Final);
        assert!(!has(&out, &Out::WipeVault));
        assert_eq!(last_state(&out).unwrap().status, Status::UpdateRequired);
    }

    #[test]
    fn server_trouble_is_retried_and_other_refusals_are_final() {
        let mut e = paired(3);
        assert_eq!(e.on_session(503, b"", "u1", at(1)).0, Exchange::Retry);
        assert_eq!(e.on_session(429, b"", "u1", at(1)).0, Exchange::Retry);
        assert_eq!(e.on_session(404, b"", "u1", at(1)).0, Exchange::Final);
        assert_eq!(e.on_session(200, b"{}", "u1", at(1)).0, Exchange::Final);
    }

    #[test]
    fn another_account_device_or_user_replaces_the_directory() {
        let mut e = connected("u1");
        let (_, out) = e.on_session(200, &session_body("acc-2", "dev-1", true), "u1", at(60));
        assert!(has(&out, &Out::WipeVault), "old key and blob must go first");
        assert_eq!(e.ids().unwrap().account, "acc-2");

        let mut e = connected("u1");
        let (_, out) = e.on_session(200, &session_body("acc-1", "dev-1", true), "u2", at(60));
        assert!(has(&out, &Out::WipeVault));
        assert_eq!(e.ids().unwrap().user, "u2");
    }

    #[test]
    fn expected_account_mismatch_keeps_nothing() {
        let mut e = paired(4);
        e.set_expected_account(Some("acc-9".into()));
        let (exchange, out) = e.on_session(200, &session_body("acc-1", "dev-1", true), "u1", at(1));
        assert_eq!(exchange, Exchange::Final);
        assert!(has(&out, &Out::WipeVault) && e.ids().is_none());
        assert!(last_state(&out).unwrap().hosts.is_empty());
    }

    #[test]
    fn names_from_the_inventory_path_survive_server_snapshots_and_persist() {
        let mut e = connected("u1");
        let hints: Vec<NameHint> = serde_json::from_value(json!([{
            "hostId": HOST, "name": "Studio", "workspaces": [{ "workspaceId": WS, "name": "app" }]
        }]))
        .unwrap();
        let out = e.set_names(&hints, at(70));
        assert!(has(&out, &Out::Persist));
        assert_eq!(e.state().hosts[0].name.as_deref(), Some("Studio"));
        assert!(e
            .set_names(&hints, at(71))
            .iter()
            .all(|o| *o != Out::Persist));
        e.on_session(200, &session_body("acc-1", "dev-1", true), "u1", at(80));
        assert_eq!(e.state().hosts[0].name.as_deref(), Some("Studio"));
    }

    #[test]
    fn sealed_directory_opens_only_with_its_key_and_ids() {
        let e = connected("u1");
        let (_, dir) = e.snapshot().unwrap();
        let key = |k: u8| {
            let mut p = 1u32.to_be_bytes().to_vec();
            p.extend([k; 32]);
            p
        };
        let mut seal = key(9);
        seal.extend([3u8; 24]);
        let blob = bridge::call(dir, "directory.seal", &json!({}), &seal).unwrap();
        let open = |k: u8, account: &str| {
            let mut p = vec![1u8];
            p.extend(key(k));
            p.extend(&blob);
            let args = json!({ "accountId": account, "deviceId": "dev-1", "minKeyId": 1 });
            bridge::new_handle("directory.open", &args, &p)
        };
        assert!(open(9, "acc-1").is_ok());
        assert!(open(8, "acc-1").is_err());
        assert!(open(9, "acc-2").is_err());
    }

    fn with_pin(fingerprint: Option<&str>) -> Vec<u8> {
        let mut body: Value =
            serde_json::from_slice(&session_body("acc-1", "dev-1", true)).unwrap();
        if let Some(f) = fingerprint {
            body["hosts"][0]["hostFingerprint"] = json!(f);
        }
        serde_json::to_vec(&body).unwrap()
    }

    #[test]
    fn a_tunnel_is_refused_for_an_unpinned_or_changed_host_key() {
        let device = DeviceInfo {
            account: "acc-1".into(),
            bundle: json!({}),
            auth_epoch: 1,
        };
        let open = |e: &mut Engine| e.open_tunnel(HOST, "net", &device, &[], &[7; 32], at(100));
        let mut e = connect(Engine::new(HASH, 9), "u1");
        assert!(e.state().hosts.is_empty());
        assert_eq!(open(&mut e).unwrap_err(), "HOST_NOT_PINNED");

        // The Host key comes from the pair the desktop Host verified, never from the server.
        let out = e.trust_pair(PAIR, "1", Some(&"a".repeat(64)), at(40));
        assert!(has(&out, &Out::Persist));
        let pair = e.state().pair.clone().unwrap();
        assert_eq!(pair.pair_id, PAIR);
        e.on_session(200, &with_pin(Some(&"a".repeat(64))), "u1", at(50));
        assert!(!e.state().hosts[0].pin_mismatch);
        assert_eq!(
            e.state().pair.as_ref().unwrap().host_id.as_deref(),
            Some(HOST)
        );
        // Pinned; what is missing is the Host bundle, not the pin.
        assert_eq!(open(&mut e).unwrap_err(), "HOST_UNKNOWN");

        // Another key from the server is a mismatch, never a new pin.
        e.on_session(200, &with_pin(Some(&"b".repeat(64))), "u1", at(60));
        assert!(e.state().hosts[0].pin_mismatch);
        assert_eq!(open(&mut e).unwrap_err(), "HOST_KEY_CHANGED");
    }

    // Regression for audit H3-2: a logout keeps the pair, so the next session cannot pin
    // whatever key the server now reports.
    #[test]
    fn a_pair_survives_a_logout_and_a_new_server_key_stays_pending() {
        let mut e = connect(Engine::new(HASH, 10), "u1");
        e.trust_pair(PAIR, "1", Some(&"a".repeat(64)), at(40));
        e.on_session(200, &with_pin(Some(&"a".repeat(64))), "u1", at(50));
        assert!(!e.state().hosts[0].pin_mismatch);
        e.wipe(Status::SignedOut, at(60));
        assert!(e.state().hosts.is_empty());
        assert!(e.state().pair.is_none());

        e.begin_exchange(at(70));
        e.on_session(200, &with_pin(Some(&"b".repeat(64))), "u1", at(80));
        assert!(
            e.state().hosts[0].pin_mismatch,
            "the old key is still pinned"
        );
        assert_eq!(e.state().pair.as_ref().unwrap().pair_id, PAIR);
    }

    const ACCOUNT: &str = "55555555-5555-4555-8555-555555555555";

    fn pair_created(sid: &str, r: &lomi_remote_crypto_canonical::pairing::HostResponse) -> Value {
        let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
        json!({ "seq": "1", "pairId": PAIR, "epoch": "1", "you": 2,
            "sid": sid, "yb": hex(&r.yb), "hostConfirm": hex(&r.host_confirm),
            "partner": { "slot": 1, "kind": "desktop", "name": "woro-server",
                "deviceId": "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c", "hostId": HOST,
                "deviceFingerprint": "b".repeat(64), "hostFingerprint": host_fp(),
                "lastSeenAt": null } })
    }

    fn server_event(data: Value) -> Value {
        json!({ "type": "server", "name": "pair.created", "data": data })
    }

    #[test]
    fn a_pair_created_is_confirmed_retried_or_exhausted_by_the_core() {
        use lomi_remote_crypto_canonical::pairing::{self as crypto};
        let mut e = Engine::new(HASH, 11);
        e.begin_exchange(at(0));
        e.on_session(200, &session_body(ACCOUNT, "dev-1", true), "u1", at(10));
        assert_eq!(
            Engine::new(HASH, 8)
                .pair_code_new(&"7".repeat(64), None, "me", None, at(0))
                .unwrap_err(),
            "REMOTE_NOT_READY"
        );
        let account: [u8; 16] = lomi_remote_core::tunnel::unhex(&ACCOUNT.replace('-', "")).unwrap();
        let pair_id: [u8; 16] = lomi_remote_core::tunnel::unhex(&PAIR.replace('-', "")).unwrap();
        // The sharer's answer to the exchange `request` for `code` (device and viewer Host keys
        // as `pair_code_new` got them).
        let answer = |code: &str, request: &Value| {
            let sid: [u8; 16] =
                lomi_remote_core::tunnel::unhex(request["sid"].as_str().unwrap()).unwrap();
            let ya: [u8; 32] =
                lomi_remote_core::tunnel::unhex(request["ya"].as_str().unwrap()).unwrap();
            let r = crypto::respond(
                &crypto::parse_code(code).unwrap(),
                &account,
                &sid,
                &ya,
                &[0xaa; 32],
                &[0xbb; 32],
                &[0x77; 32],
                &[0x88; 32],
                &pair_id,
            )
            .unwrap();
            pair_created(request["sid"].as_str().unwrap(), &r)
        };
        let outcome = |e: &mut Engine, data: Value, now| {
            let mut out = Vec::new();
            e.link_event(&server_event(data), at(now), &mut out);
            out
        };

        let offer = e
            .pair_code_new(&"7".repeat(64), Some(&"8".repeat(64)), "me", None, at(20))
            .unwrap();
        let code = offer["code"].as_str().unwrap().to_owned();
        assert_eq!(code.len(), 8);
        assert_eq!(offer["request"]["name"], "me");

        // An event for another exchange is dropped.
        let mut stale = answer(&code, &offer["request"]);
        stale["sid"] = json!("00".repeat(16));
        assert!(outcome(&mut e, stale, 25).is_empty());

        // Two typos keep the code and start a new exchange each; the third one uses it up.
        let wrong = if code == "K7Q4M2XD" {
            "K7Q4M2XE"
        } else {
            "K7Q4M2XD"
        };
        let mut request = offer["request"].clone();
        for exchange in 2..=3 {
            let out = outcome(&mut e, answer(wrong, &request), 30);
            let Some(Out::PairCreated(Ok(done))) = out.last() else {
                panic!("no retry: {out:?}");
            };
            assert_eq!(done["outcome"], "retry");
            assert_eq!(done["exchange"], exchange);
            assert_eq!(done["code"], code);
            assert_ne!(done["retry"]["sid"], request["sid"]);
            request = done["retry"].clone();
        }
        let out = outcome(&mut e, answer(wrong, &request), 35);
        let Some(Out::PairCreated(Ok(done))) = out.last() else {
            panic!("not failed: {out:?}");
        };
        assert_eq!(
            (done["outcome"].as_str(), done["reason"].as_str()),
            (Some("failed"), Some("exhausted"))
        );
        assert!(!e.pair_code_cancel());

        // A fresh code answered correctly is adopted and the key pinned.
        let offer = e
            .pair_code_new(&"7".repeat(64), Some(&"8".repeat(64)), "me", None, at(40))
            .unwrap();
        let code = offer["code"].as_str().unwrap();
        let out = outcome(&mut e, answer(code, &offer["request"]), 50);
        let Some(Out::PairCreated(Ok(done))) = out.last() else {
            panic!("not adopted: {out:?}");
        };
        assert_eq!(done["outcome"], "paired");
        assert_eq!(done["partnerName"], "woro-server");
        assert_eq!(done["pairId"], PAIR);
        assert_eq!(done["confirm"]["pairId"], PAIR);
        assert_eq!(done["confirm"]["deviceConfirm"].as_str().unwrap().len(), 64);
        assert_eq!(done["partnerDeviceFingerprint"], "b".repeat(64));
        assert!(out.contains(&Out::Persist));
        assert_eq!(e.state().pair.as_ref().unwrap().pair_id, PAIR);
        assert!(!e.pair_code_cancel());
    }

    #[test]
    fn a_host_directory_message_the_core_refuses_changes_nothing() {
        let mut e = connected("u1");
        e.tunnel_hosts.insert(5, HOST.into());
        e.directories.insert((5, 2));
        let mut out = Vec::new();
        e.note_directory(5, b"not postcard", &mut out);
        e.note_directory(6, b"another tunnel", &mut out);
        assert!(out.is_empty());
    }

    #[test]
    fn tunnel_operations_need_a_known_tunnel_and_an_allowed_name() {
        let mut e = connected("u1");
        for (tunnel, op) in [(9, "tunnel.close"), (9, "tunnel.start"), (0, "link.stop")] {
            let err = e.tunnel_op(tunnel, op, json!({}), &[], at(80)).unwrap_err();
            assert_eq!(err, "TUNNEL_CLOSED");
        }
    }

    #[test]
    fn session_body_carries_the_contract_hash_and_no_credential() {
        let e = Engine::new(HASH, 5);
        let body: Value = serde_json::from_slice(&e.session_body()).unwrap();
        assert_eq!(body, json!({ "contractHash": HASH }));
    }

    #[test]
    fn a_relay_that_rejects_the_link_is_retried_with_growing_delays() {
        let mut e = paired(6);
        let body = session_body("acc-1", "dev-1", true);
        let reject = frame::encode_frame(
            &Frame::ReadyErr {
                code: frame::ReadyErrorCode::AuthFailed,
                older: None,
            },
            frame::MAX_FRAME_BYTES,
        )
        .unwrap();
        let mut delays = Vec::new();
        for round in 0..7u64 {
            let t = round * 100;
            let (exchange, out) = e.on_session(200, &body, "u1", at(t));
            assert_eq!(
                exchange,
                Exchange::Done,
                "a Done answer must not reset the backoff"
            );
            assert!(has(&out, &Out::Connect));
            e.on_open(at(t + 1));
            let out = e.on_message(&reject, at(t + 2));
            delays.extend(out.iter().filter_map(|o| match o {
                Out::NeedTokenLater(ms) => Some(*ms),
                _ => None,
            }));
        }
        assert_eq!(
            delays,
            [1_000, 2_000, 5_000, 10_000, 30_000, 30_000, 30_000]
        );
        // Reaching READY resets it: the next rejection starts again at 1 s.
        e.on_session(200, &body, "u1", at(900));
        e.on_open(at(901));
        e.on_message(&ready_frame(1_300_000), at(902));
        e.on_close(at(903));
        let mut now = 904;
        let mut out = e.tick(at(now));
        while !has(&out, &Out::Connect) {
            now += 500;
            out = e.tick(at(now));
        }
        e.on_open(at(now));
        let out = e.on_message(&reject, at(now + 1));
        assert!(has(&out, &Out::NeedTokenLater(1_000)));
    }

    #[test]
    fn repeated_session_answers_on_a_ready_link_never_reconnect() {
        let mut e = connected("u1");
        for t in 1..5 {
            let (_, out) =
                e.on_session(200, &session_body("acc-1", "dev-1", true), "u1", at(40 + t));
            assert!(!has(&out, &Out::Connect) && !has(&out, &Out::Close));
        }
    }

    #[test]
    fn cache_of_another_expected_account_is_wiped_not_shown_and_a_late_cache_is_ignored() {
        let dir = || new_dir("acc-1", "dev-1");
        let ids = || Ids {
            account: "acc-1".into(),
            device: "dev-1".into(),
            user: "u1".into(),
        };
        let mut e = paired(8);
        e.set_expected_account(Some("ACC-9".into()));
        let out = e.load_cache(dir(), ids(), at(0));
        assert_eq!(out, vec![Out::WipeVault]);
        assert!(e.ids().is_none());

        e.set_expected_account(Some("ACC-1".into()));
        assert!(has(
            &e.load_cache(dir(), ids(), at(1)),
            &Out::Mark("core-list-cached", Some(("hosts", 0)))
        ));
        // Case-insensitive match; a second (late) cache does not replace what is shown.
        assert!(e.load_cache(dir(), ids(), at(2)).is_empty());

        let mut e = connected("u1");
        assert!(e.load_cache(dir(), ids(), at(50)).is_empty());
    }
    fn rec(tag: u8, body: &[u8]) -> Vec<u8> {
        let mut v = vec![tag];
        v.extend((body.len() as u32).to_be_bytes());
        v.extend(body);
        v
    }

    // Fake handles for the tests below. The core's registry numbers real handles from 1 and
    // the engine frees its tunnels on drop, so small fake numbers freed real handles of
    // tests running in parallel (`badHandle`, audit F-FLAKY-PIN).
    const RACE: u32 = 0x7000_0007;
    const RELAY: u32 = 0x7000_0008;
    const DIRECT: u32 = 0x7000_0009;

    /// A race over a relay member and a direct member, as `race.new` would have made it.
    fn with_race(e: &mut Engine) {
        e.races.insert(
            RACE,
            RaceInfo {
                host: "host-1".into(),
                members: vec![DIRECT, RELAY],
                direct: vec![DIRECT],
                winner: None,
            },
        );
        e.member_race.extend([(RELAY, RACE), (DIRECT, RACE)]);
        e.tunnels.push(RACE);
        e.tunnel_hosts.insert(RACE, "host-1".into());
    }

    #[test]
    fn direct_records_keep_the_order_the_core_produced_them_in() {
        let mut e = paired(20);
        with_race(&mut e);
        let direct = |n: u8| {
            let mut b = DIRECT.to_be_bytes().to_vec();
            b.extend([0, 0, 0, 1, n]);
            rec(7, &b)
        };
        let mut data = direct(1);
        data.extend(rec(
            4,
            format!(r#"{{"type":"directClose","tunnel":{DIRECT}}}"#).as_bytes(),
        ));
        data.extend(direct(2));
        let mut out = Vec::new();
        e.records(&data, at(1), &mut out);
        let kinds: Vec<_> = out
            .iter()
            .map(|o| match o {
                Out::Direct { bytes, .. } => bytes[4],
                Out::DirectClose { .. } => 0,
                _ => 99,
            })
            .collect();
        assert_eq!(kinds, [1, 0, 2]);
    }

    #[test]
    fn the_ui_sees_the_race_handle_the_path_and_the_winner_only() {
        let mut e = paired(21);
        with_race(&mut e);
        let mut out = Vec::new();
        e.event(
            json!({"type": "raceState", "race": RACE, "state": "won", "path": "direct", "tunnel": DIRECT}),
            at(1),
            &mut out,
        );
        e.event(
            json!({"type": "tunnelState", "state": "open", "tunnel": DIRECT}),
            at(2),
            &mut out,
        );
        assert_eq!(e.races[&RACE].winner, Some(DIRECT));
        let events: Vec<_> = out
            .iter()
            .filter_map(|o| match o {
                Out::Tunnel(TunnelOut::Event { tunnel, event }) => {
                    Some((*tunnel, event["type"].clone(), event["path"].clone()))
                }
                _ => None,
            })
            .collect();
        assert_eq!(
            events,
            [
                (RACE, json!("raceState"), json!("direct")),
                (RACE, json!("tunnelState"), json!(null)),
            ]
        );
        // Operations go to the winner; a tunnel without one is not usable yet.
        with_race(&mut e);
        e.races.get_mut(&RACE).unwrap().winner = None;
        assert_eq!(
            e.tunnel_op(RACE, "tunnel.cursors", json!({}), &[], at(3))
                .unwrap_err(),
            "TUNNEL_CLOSED"
        );
    }

    #[test]
    fn a_lost_path_resumes_from_its_cursors_and_a_requested_close_forgets_them() {
        let mut e = paired(22);
        with_race(&mut e);
        let mut out = Vec::new();
        e.event(
            json!({"type": "tunnelState", "state": "closed", "reason": "socketClosed", "tunnel": DIRECT}),
            at(1),
            &mut out,
        );
        e.event(
            json!({"type": "pathLost", "race": RACE, "path": "direct", "tunnel": DIRECT, "reason": "socketClosed",
                   "cursors": [{"stream": 3, "kind": "terminal", "cursor": 42}]}),
            at(1),
            &mut out,
        );
        // The race is freed once the record list is done, not in the middle of it.
        assert!(e.races.contains_key(&RACE) && e.dead == [RACE]);
        assert_eq!(
            e.resume["host-1"],
            [json!({"kind": "terminal", "cursor": 42})]
        );
        e.records(&[], at(2), &mut out);
        assert!(e.races.is_empty() && e.member_race.is_empty());
        assert!(out.contains(&Out::DirectClose { tunnel: DIRECT }));

        with_race(&mut e);
        e.event(
            json!({"type": "tunnelState", "state": "closed", "reason": "requested", "tunnel": RELAY}),
            at(3),
            &mut out,
        );
        assert!(e.resume.is_empty());
    }
}
