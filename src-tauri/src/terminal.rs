use crate::{
    files::main_window,
    shell::{self, Profile},
};
use lomi_remote_protocol::{SessionEpoch, TerminalSessionId};
use lomi_terminal::{OwnerEvent, SpawnProfile, TerminalService};
use portable_pty::CommandBuilder;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{Arc, Mutex, Weak},
    thread,
};
use tauri::{
    ipc::{Channel, Response},
    Manager, State, Window,
};

#[cfg(unix)]
use lomi_control_core::{terminal::TerminalControl, terminal_io};
#[cfg(unix)]
use std::time::{Duration, Instant};

// Local scrollback lives in xterm.js; this model only serves remote viewers.
const HISTORY_LINES: usize = 1000;

pub mod clipboard;

#[derive(Default)]
struct Flow {
    pending: usize,
    closed: bool,
    /// The size this app last gave the session (columns, rows); any other is another device's.
    owner_size: Option<(usize, usize)>,
    #[cfg(unix)]
    control: Option<Arc<Mutex<TerminalControl>>>,
    #[cfg(unix)]
    sequence: u64,
}

struct Session {
    service: Arc<TerminalService>,
    id: TerminalSessionId,
    epoch: SessionEpoch,
    flow: Mutex<Flow>,
    // Serializes input writers; false once the session is closed.
    input: Mutex<bool>,
    pid: Option<u32>,
    profile: Profile,
}

/// Random, so an embedded Host can record these sessions next to its own across restarts.
fn fresh_ids() -> (TerminalSessionId, SessionEpoch) {
    let mut bytes = [0_u8; 32];
    ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut bytes)
        .expect("system randomness");
    // Force a set bit so neither half is the rejected nil identifier.
    bytes[0] |= 1;
    bytes[16] |= 1;
    let (id, epoch) = bytes.split_at(16);
    (
        TerminalSessionId::from_bytes(id.try_into().expect("16 bytes")).expect("non-nil"),
        SessionEpoch::from_bytes(epoch.try_into().expect("16 bytes")).expect("non-nil"),
    )
}

impl Session {
    fn resize(&self, rows: u16, cols: u16) -> Result<(), String> {
        let flow = self.flow.lock().map_err(|error| error.to_string())?;
        if flow.closed {
            return Err("Terminal closed.".into());
        }
        self.service
            .owner_resize(self.id, self.epoch, rows, cols)
            .map_err(|error| format!("Cannot resize the terminal: {error:?}"))?;
        let mut flow = flow;
        flow.owner_size = Some((cols.into(), rows.into()));
        drop(flow);
        Ok(())
    }

    #[cfg(unix)]
    fn control(&self) -> Option<Arc<Mutex<TerminalControl>>> {
        self.flow.lock().ok().and_then(|f| f.control.clone())
    }

    #[cfg(unix)]
    fn foreground_group(&self) -> Option<u32> {
        self.service
            .foreground_process_group(self.id)
            .ok()
            .flatten()
    }

    /// Writes within 2 s while `allowed` holds, as the agent control contract requires.
    #[cfg(unix)]
    fn write_bounded(
        &self,
        bytes: &[u8],
        allowed: impl Fn() -> bool,
    ) -> Result<usize, terminal_io::WriteFailure> {
        use lomi_control_protocol::ErrorCode;
        let failure = |code, written| terminal_io::WriteFailure { code, written };
        if bytes.len() > 256 * 1024 {
            return Err(failure(ErrorCode::ResourceExhausted, 0));
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        match self
            .service
            .owner_input_until(self.id, self.epoch, bytes, deadline, &allowed)
        {
            Ok(written) if written == bytes.len() => Ok(written),
            Ok(written) if allowed() => Err(failure(ErrorCode::DeadlineExceeded, written)),
            Ok(written) => Err(failure(ErrorCode::ControlRevoked, written)),
            Err(_) => Err(failure(ErrorCode::OutcomeUnknown, 0)),
        }
    }

    #[cfg(unix)]
    fn protected_origin(&self, peers: &[u32]) -> bool {
        #[cfg(target_os = "macos")]
        {
            let Some(shell_pid) = self.pid else {
                return true;
            };
            if self
                .foreground_program()
                .is_some_and(|p| matches!(p.as_str(), "codex" | "claude" | "agy" | "cursor-agent"))
            {
                return true;
            }
            for &peer in peers {
                let mut pid = peer;
                let mut resolved = false;
                for _ in 0..128 {
                    if pid == shell_pid {
                        return true;
                    }
                    if pid <= 1 {
                        resolved = true;
                        break;
                    }
                    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
                    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
                    let count = unsafe {
                        libc::proc_pidinfo(
                            pid as i32,
                            libc::PROC_PIDTBSDINFO,
                            // Include retained/exiting ancestors. XNU only looks
                            // up zombie BSD identities when this argument is set.
                            1,
                            info.as_mut_ptr().cast(),
                            size,
                        )
                    };
                    if count != size {
                        return true;
                    }
                    let info = unsafe { info.assume_init() };
                    if info.pbi_pid != pid || info.pbi_ppid == pid {
                        return true;
                    }
                    pid = info.pbi_ppid;
                }
                if !resolved {
                    return true;
                }
            }
            peers.is_empty()
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = peers;
            true
        }
    }

    fn has_foreground_process(&self) -> bool {
        #[cfg(unix)]
        if self
            .foreground_group()
            .is_some_and(|group| Some(group) != self.pid)
        {
            return true;
        }
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        if self.foreground_program().is_some() {
            // exec can replace the shell without changing its PID or process group.
            return true;
        }
        false
    }

    fn title_process(&self) -> Option<crate::cli_titles::TitleProcess> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        if self.profile.distro.is_none() {
            let group = self.foreground_group()?;
            return crate::cli_titles::process_in_group(group);
        }
        None
    }

    #[cfg(target_os = "linux")]
    fn foreground_program(&self) -> Option<String> {
        let pid = self.foreground_group()? as i32;
        if Some(pid as u32) == self.pid {
            let executable = std::fs::read_link(format!("/proc/{pid}/exe")).ok()?;
            if executable == std::fs::canonicalize(&self.profile.program).ok()? {
                return None;
            }
        }
        // Read only the process name, never command arguments or CLI state files.
        std::fs::read_to_string(format!("/proc/{pid}/comm"))
            .ok()
            .map(|name| name.trim_end_matches('\n').to_owned())
    }

    #[cfg(target_os = "macos")]
    fn foreground_program(&self) -> Option<String> {
        use std::{ffi::c_void, os::unix::ffi::OsStringExt};

        #[link(name = "proc")]
        unsafe extern "C" {
            fn proc_pidpath(pid: i32, buffer: *mut c_void, size: u32) -> i32;
        }

        let pid = self.foreground_group()? as i32;
        // libproc requires at most PROC_PIDPATHINFO_MAXSIZE (4 * MAXPATHLEN).
        // Read only the executable path, never the process's arguments or environment.
        let mut buffer = vec![0u8; 4096];
        let count = unsafe { proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
        if count <= 0 {
            return None;
        }
        buffer.truncate(buffer.iter().position(|byte| *byte == 0)?);
        let executable = PathBuf::from(std::ffi::OsString::from_vec(buffer));
        if Some(pid as u32) == self.pid
            && executable == std::fs::canonicalize(&self.profile.program).ok()?
        {
            return None;
        }
        Some(executable.file_name()?.to_string_lossy().into_owned())
    }

    fn stop(&self) {
        #[cfg(unix)]
        if let Some(control) = self.control() {
            if let Ok(mut control) = control.lock() {
                control.revoke();
            }
        }
        if let Ok(mut flow) = self.flow.lock() {
            flow.closed = true;
        }
        // Already retired after an exit is fine.
        let _ = self.service.stop(self.id);
        if let Ok(mut input) = self.input.lock() {
            *input = false;
        }
    }
}

#[derive(Clone)]
pub struct Terminals {
    service: Arc<TerminalService>,
    sessions: Arc<Mutex<HashMap<String, Arc<Session>>>>,
    pub(crate) activity: crate::activity::Activity,
}

impl Default for Terminals {
    fn default() -> Self {
        Self {
            service: Arc::new(TerminalService::attended()),
            sessions: Arc::default(),
            activity: crate::activity::Activity::default(),
        }
    }
}

#[derive(Clone)]
pub struct Shells {
    pub profiles: Vec<Profile>,
    pub integration: PathBuf,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartRequest {
    id: String,
    profile_id: String,
    cwd: String,
    cols: u16,
    rows: u16,
    #[serde(default)]
    agent_ticket: Option<AgentTicket>,
    #[serde(default)]
    cli_launch: Option<crate::cli_catalog::TitleCli>,
    /// A session already running in the shared service (opened from another device through
    /// the embedded Host): the tab shows it instead of starting a shell.
    #[serde(default)]
    attach: Option<AttachSession>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AttachSession {
    session_id: TerminalSessionId,
    session_epoch: SessionEpoch,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AgentTicket {
    operation_id: String,
    nonce: String,
}

fn validate_start_request(request: &StartRequest) -> Result<(), String> {
    if request.agent_ticket.is_some() && request.cli_launch.is_some() {
        return Err("Agent control terminals cannot launch a separate CLI.".into());
    }
    if request.attach.is_some() && (request.agent_ticket.is_some() || request.cli_launch.is_some())
    {
        return Err("An attached terminal runs no new program.".into());
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Started {
    cwd: String,
    profile_id: String,
}

#[derive(Serialize, Clone)]
pub struct Exit {
    code: Option<u32>,
}

fn size(cols: u16, rows: u16) -> Result<(u16, u16), String> {
    if cols == 0 || rows == 0 || cols > 1000 || rows > 1000 {
        return Err("Terminal dimensions must be between 1 and 1000 cells.".into());
    }
    // lomi-terminal needs at least 2 rows and 2 columns. A pane that fits one cell (large
    // font, low pane) still starts its shell, which then draws for 2.
    Ok((rows.max(2), cols.max(2)))
}

fn spawn_profile(command: &CommandBuilder, rows: u16, cols: u16) -> Result<SpawnProfile, String> {
    let argv = command.get_argv();
    let program = argv
        .first()
        .ok_or("The selected shell has no executable path.")?;
    Ok(SpawnProfile {
        executable: PathBuf::from(program),
        args: argv[1..]
            .iter()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect(),
        // WSL commands carry their directory in the arguments.
        cwd: command.get_cwd().map_or_else(shell::home, PathBuf::from),
        // lomi-terminal clears the environment, so pass the inherited one explicitly.
        environment: command
            .iter_full_env_as_str()
            .map(|(name, value)| (name.to_owned(), value.to_owned()))
            .collect(),
        // The desktop keeps its own shell integration through arguments and variables.
        shell_integration: None,
        rows,
        cols,
        history: HISTORY_LINES,
    })
}

impl Terminals {
    /// The service the embedded Host serves remotely; it shares every session with this app.
    pub(crate) fn service(&self) -> Arc<TerminalService> {
        self.service.clone()
    }

    /// Whether a tab of this app shows `session` (Host terminals opened elsewhere do not).
    pub(crate) fn shows(&self, session: TerminalSessionId) -> bool {
        self.sessions
            .lock()
            .is_ok_and(|sessions| sessions.values().any(|s| s.id == session))
    }

    /// Whether the shared service still runs this session (any device may show it).
    pub(crate) fn live(&self, session: TerminalSessionId, epoch: SessionEpoch) -> bool {
        self.service.state(session, epoch).is_ok()
            && matches!(self.service.child_pid(session), Ok(Some(_)))
    }

    /// Native identity of a live terminal by its frontend id (Host adoption on sharing).
    pub(crate) fn session_ids(&self, id: &str) -> Option<(TerminalSessionId, SessionEpoch)> {
        let sessions = self.sessions.lock().ok()?;
        sessions.get(id).map(|session| (session.id, session.epoch))
    }

    fn busy(&self, ids: &[String]) -> Result<Vec<String>, String> {
        let sessions: Vec<_> = self
            .sessions
            .lock()
            .map_err(|error| error.to_string())?
            .iter()
            .filter(|(id, _)| ids.contains(id))
            .map(|(id, session)| (id.clone(), session.clone()))
            .collect();
        if sessions.is_empty() {
            return Ok(Vec::new());
        }
        let parents = process_parents()?;
        Ok(sessions
            .into_iter()
            .filter(|(_, session)| {
                // WSL processes are outside the host process tree, so these sessions
                // require close confirmation without a host-side child lookup.
                session.profile.distro.is_some()
                    || session.has_foreground_process()
                    || session.pid.is_none_or(|pid| parents.contains(&pid))
            })
            .map(|(id, _)| id)
            .collect())
    }

    pub(crate) fn validate_notification_session(&self, id: Option<&str>) -> Result<(), String> {
        let session = self.get(id.ok_or("A live terminal session is required.")?)?;
        if session
            .flow
            .lock()
            .map_err(|_| "Terminal unavailable.")?
            .closed
        {
            return Err("The terminal session is no longer running.".into());
        }
        // Membership in the native registry authenticates ownership; CLI names
        // and renderer labels are never used as notification authority.
        Ok(())
    }

    /// OSC 9/777 signals count only while a known agent CLI owns the terminal's
    /// foreground; any other program output is untrusted (Audit 2026-12: D2-5).
    /// Where process detection is unavailable (Windows, WSL) they stay accepted.
    pub(crate) fn may_signal_agent(&self, id: Option<&str>) -> bool {
        let Some(session) = id.and_then(|id| self.get(id).ok()) else {
            return false;
        };
        cfg!(not(unix)) || session.profile.distro.is_some() || session.title_process().is_some()
    }

    pub(crate) fn notification_agent(
        &self,
        session_id: Option<&str>,
    ) -> Option<crate::cli_catalog::TitleCli> {
        self.get(session_id?)
            .ok()?
            .title_process()
            .map(|process| process.cli)
    }

    pub fn check_title_process(
        &self,
        id: &str,
        process: crate::cli_titles::TitleProcess,
    ) -> Result<(), String> {
        if self.get(id)?.title_process() != Some(process) {
            return Err(
                "The CLI is no longer running in this terminal. Check the settings again.".into(),
            );
        }
        Ok(())
    }

    fn get(&self, id: &str) -> Result<Arc<Session>, String> {
        self.sessions
            .lock()
            .map_err(|error| error.to_string())?
            .get(id)
            .cloned()
            .ok_or_else(|| "The terminal session is no longer running.".into())
    }

    pub fn stop_all(&self) {
        let sessions: Vec<_> = self
            .sessions
            .lock()
            .map(|mut sessions| sessions.drain().map(|(_, session)| session).collect())
            .unwrap_or_default();
        for session in sessions {
            session.stop();
        }
    }

    pub fn close(&self, id: &str) -> Result<(), String> {
        let session = self
            .sessions
            .lock()
            .map_err(|_| "Terminal state is unavailable.")?
            .get(id)
            .cloned();
        if let Some(session) = session {
            session.stop();
            let mut sessions = self
                .sessions
                .lock()
                .map_err(|_| "Terminal state is unavailable.")?;
            if sessions
                .get(id)
                .is_some_and(|current| Arc::ptr_eq(current, &session))
            {
                sessions.remove(id);
            }
        }
        Ok(())
    }

    pub fn acknowledge(&self, id: &str, bytes: usize) {
        if let Ok(session) = self.get(id) {
            if let Ok(mut flow) = session.flow.lock() {
                #[cfg(unix)]
                if let Some(control) = &flow.control {
                    if let Ok(mut control) = control.lock() {
                        control.acknowledge(bytes);
                    }
                }
                flow.pending = flow.pending.saturating_sub(bytes);
            }
            let _ = session.service.owner_ack(session.id, bytes);
        }
    }

    fn start(
        &self,
        shells: &Shells,
        request: StartRequest,
        output: Channel<Response>,
        exited: Channel<Exit>,
    ) -> Result<Started, String> {
        self.start_control(
            shells,
            request,
            output,
            exited,
            #[cfg(unix)]
            None,
        )
    }
    fn start_control(
        &self,
        shells: &Shells,
        request: StartRequest,
        output: Channel<Response>,
        exited: Channel<Exit>,
        #[cfg(unix)] control: Option<Arc<Mutex<TerminalControl>>>,
    ) -> Result<Started, String> {
        validate_start_request(&request)?;
        if request.id.is_empty() || request.id.len() > 128 {
            return Err("Invalid terminal identifier.".into());
        }
        let profile = shells
            .profiles
            .iter()
            .find(|profile| profile.id == request.profile_id)
            .cloned()
            .ok_or("The selected shell is no longer installed. Choose another shell.")?;
        let (command, cwd) = if request.attach.is_some() {
            (None, request.cwd.clone())
        } else if let Some(cli) = request.cli_launch {
            let resolved =
                crate::cli_launch::resolve_cli(&profile, &request.cwd, &shells.integration, cli)?;
            let (command, cwd) = shell::build_with_cli(
                &profile,
                &request.cwd,
                &shells.integration,
                &resolved.program,
                resolved.argument,
            )?;
            (Some(command), cwd)
        } else {
            let (command, cwd) = shell::build(&profile, &request.cwd, &shells.integration)?;
            (Some(command), cwd)
        };
        #[cfg(unix)]
        if let Some(control) = &control {
            if !control
                .lock()
                .map_err(|_| "Control unavailable")?
                .authorized()
            {
                return Err("Control revoked before terminal start".into());
            }
        }
        let (rows, cols) = size(request.cols, request.rows)?;
        let (id, epoch) = match (&request.attach, &command) {
            (Some(attach), _) => (attach.session_id, attach.session_epoch),
            (None, Some(command)) => {
                let spawn = spawn_profile(command, rows, cols)?;
                let (id, epoch) = fresh_ids();
                self.service
                    .spawn(id, epoch, &spawn)
                    .map_err(|error| format!("Cannot start {}: {error:?}", profile.name))?;
                (id, epoch)
            }
            (None, None) => return Err("Invalid terminal request.".into()),
        };
        let tap = match self.service.owner_output(id, epoch) {
            Ok(tap) => tap,
            // The Host's session stays; it only cannot be shown here (closed or shown already).
            Err(_) if request.attach.is_some() => {
                return Err("The shared terminal is no longer available.".into());
            }
            Err(error) => {
                let _ = self.service.stop(id);
                return Err(format!("Cannot start {}: {error:?}", profile.name));
            }
        };
        if request.attach.is_some() {
            let _ = self.service.owner_resize(id, epoch, rows, cols);
        }
        let session = Arc::new(Session {
            pid: self.service.child_pid(id).ok().flatten(),
            service: self.service.clone(),
            id,
            epoch,
            profile: profile.clone(),
            flow: Mutex::new(Flow {
                #[cfg(unix)]
                control,
                owner_size: Some((cols.into(), rows.into())),
                ..Flow::default()
            }),
            input: Mutex::new(true),
        });
        {
            let mut sessions = self.sessions.lock().map_err(|error| error.to_string())?;
            if sessions.contains_key(&request.id) {
                drop(sessions);
                session.stop();
                return Err("A terminal with this identifier already exists.".into());
            }
            sessions.insert(request.id.clone(), session.clone());
        }
        let sessions = Arc::downgrade(&self.sessions);
        thread::spawn(move || {
            read_output(&tap, &session, &sessions, &request.id, &output, &exited)
        });
        Ok(Started {
            cwd,
            profile_id: profile.id,
        })
    }

    #[cfg(unix)]
    pub(crate) fn agent_attach(
        &self,
        generation: &str,
        control: &Arc<Mutex<TerminalControl>>,
        profile: &lomi_control_protocol::control::TerminalProfile,
        peers: &[u32],
    ) -> Result<(), lomi_control_protocol::ErrorCode> {
        use lomi_control_protocol::ErrorCode;
        let session = self
            .get(generation)
            .map_err(|_| ErrorCode::StaleGeneration)?;
        let input = session
            .input
            .try_lock()
            .map_err(|_| ErrorCode::TargetBusy)?;
        if !*input {
            return Err(ErrorCode::StaleGeneration);
        }
        if session.profile.id != profile.id
            || lomi_control_core::broker::certificate_hash(
                &serde_json::to_vec(&session.profile).map_err(|_| ErrorCode::HostUnqualified)?,
            ) != profile.revision
        {
            return Err(ErrorCode::HostUnqualified);
        }
        if session.protected_origin(peers) {
            return Err(ErrorCode::ProtectedOriginTerminal);
        }
        let mut flow = session.flow.try_lock().map_err(|_| ErrorCode::TargetBusy)?;
        if flow.closed {
            return Err(ErrorCode::StaleGeneration);
        }
        if flow.pending != 0 {
            return Err(ErrorCode::TargetBusy);
        }
        let mut observer = control.try_lock().map_err(|_| ErrorCode::TargetBusy)?;
        if !observer.authorized() {
            return Err(ErrorCode::ControlRevoked);
        }
        // Only attach at an acknowledged producer boundary. No second PTY reader.
        observer.set_sequence_base(flow.sequence);
        if let Some(previous) = &flow.control {
            if let Ok(mut previous) = previous.try_lock() {
                previous.detach();
            } else {
                return Err(ErrorCode::TargetBusy);
            }
        }
        flow.control = Some(control.clone());
        Ok(())
    }

    #[cfg(unix)]
    pub(crate) fn agent_close(
        &self,
        generation: &str,
        control: &Arc<Mutex<TerminalControl>>,
        peers: &[u32],
        commit: bool,
    ) -> Result<(), lomi_control_protocol::ErrorCode> {
        use lomi_control_protocol::ErrorCode;
        #[cfg(target_os = "macos")]
        {
            let mut sessions = self
                .sessions
                .try_lock()
                .map_err(|_| ErrorCode::TargetBusy)?;
            let Some(session) = sessions.get(generation).cloned() else {
                let observation = control.try_lock().map_err(|_| ErrorCode::TargetBusy)?;
                return if observation.exited && !observation.human_owned && observation.authorized()
                {
                    Ok(())
                } else {
                    Err(ErrorCode::StaleGeneration)
                };
            };
            if session.control().is_none_or(|c| !Arc::ptr_eq(&c, control)) {
                return Err(ErrorCode::StaleGeneration);
            }
            let mut input = session
                .input
                .try_lock()
                .map_err(|_| ErrorCode::TargetBusy)?;
            let mut observation = control.try_lock().map_err(|_| ErrorCode::TargetBusy)?;
            if observation.human_owned || !observation.authorized() {
                return Err(ErrorCode::ControlRevoked);
            }
            if session.protected_origin(peers) {
                return Err(ErrorCode::ProtectedOriginTerminal);
            }
            if observation.prompt() != lomi_control_core::terminal::Prompt::Ready
                || session.has_foreground_process()
            {
                return Err(ErrorCode::TargetBusy);
            }
            let pid = session.pid.ok_or(ErrorCode::TargetBusy)?;
            let mut child: libc::pid_t = 0;
            let child_count = unsafe {
                libc::proc_listchildpids(
                    pid as libc::pid_t,
                    (&mut child as *mut libc::pid_t).cast(),
                    std::mem::size_of_val(&child) as i32,
                )
            };
            if child_count != 0 {
                return Err(ErrorCode::TargetBusy);
            }
            if !commit {
                return Ok(());
            }
            if !observation.authorized() {
                return Err(ErrorCode::ControlRevoked);
            }
            let mut flow = session.flow.try_lock().map_err(|_| ErrorCode::TargetBusy)?;
            observation.revoke();
            session
                .service
                .stop(session.id)
                // An already exited and retired session is closed, which is what was asked.
                .or_else(|e| match e {
                    lomi_terminal::Error::SessionMissing | lomi_terminal::Error::SessionExited => {
                        Ok(())
                    }
                    _ => Err(ErrorCode::OutcomeUnknown),
                })?;
            flow.closed = true;
            *input = false;
            sessions.remove(generation);
            Ok(())
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (generation, control, peers, commit);
            Err(ErrorCode::HostUnqualified)
        }
    }
    #[cfg(unix)]
    pub(crate) fn agent_run(
        &self,
        request: lomi_control_core::broker::TerminalDispatchRequest,
    ) -> Result<(), lomi_control_core::terminal_io::WriteFailure> {
        use lomi_control_protocol::ErrorCode;
        let failure = |code| terminal_io::WriteFailure { code, written: 0 };
        let session = self
            .get(&request.generation)
            .map_err(|_| failure(ErrorCode::StaleGeneration))?;
        if session
            .control()
            .is_none_or(|c| !Arc::ptr_eq(&c, &request.control))
        {
            return Err(failure(ErrorCode::StaleGeneration));
        }
        let input = session
            .input
            .lock()
            .map_err(|_| failure(ErrorCode::AppUnavailable))?;
        if !*input {
            return Err(failure(ErrorCode::StaleGeneration));
        }
        let permitted = || {
            let peers = (request.permit)().ok_or(ErrorCode::ControlRevoked)?;
            if session.protected_origin(&peers) {
                return Err(ErrorCode::ProtectedOriginTerminal);
            }
            Ok(())
        };
        permitted().map_err(failure)?;
        let bytes = {
            let mut control = request
                .control
                .lock()
                .map_err(|_| failure(ErrorCode::AppUnavailable))?;
            if let Some(target) = &request.interrupt {
                control.prepare_interrupt(&request.lease, target)
            } else {
                control.prepare_run(
                    &request.lease,
                    &request.operation,
                    &request.command,
                    session.has_foreground_process(),
                )
            }
        }
        .map_err(failure)?;
        session
            .write_bounded(&bytes, || permitted().is_ok())
            .map(|_| ())
    }
    #[cfg(unix)]
    pub(crate) fn agent_input(
        &self,
        request: lomi_control_core::broker::TerminalInputRequest,
    ) -> Result<lomi_control_core::terminal::InputReceipt, lomi_control_protocol::ErrorCode> {
        use lomi_control_core::terminal::InputReceipt;
        use lomi_control_protocol::ErrorCode;
        let session = self
            .get(&request.generation)
            .map_err(|_| ErrorCode::StaleGeneration)?;
        if session
            .control()
            .is_none_or(|c| !Arc::ptr_eq(&c, &request.control))
        {
            return Err(ErrorCode::StaleGeneration);
        }
        let input = session
            .input
            .lock()
            .map_err(|_| ErrorCode::AppUnavailable)?;
        if !*input {
            return Err(ErrorCode::StaleGeneration);
        }
        let permitted = || {
            let peers = (request.permit)().ok_or(ErrorCode::ControlRevoked)?;
            if session.protected_origin(&peers) {
                return Err(ErrorCode::ProtectedOriginTerminal);
            }
            Ok(())
        };
        permitted()?;
        if let Some(ack) = request
            .control
            .lock()
            .map_err(|_| ErrorCode::AppUnavailable)?
            .prepare_input(&request.lease, request.sequence, &request.payload)?
        {
            return Ok(ack);
        }
        let result = session.write_bounded(&request.payload, || permitted().is_ok());
        request
            .control
            .lock()
            .map_err(|_| ErrorCode::AppUnavailable)?
            .finish_input(request.sequence, result.is_ok());
        Ok(if result.is_ok() {
            InputReceipt::Dispatched
        } else {
            InputReceipt::OutcomeUnknown
        })
    }

    fn write(&self, id: &str, data: &str) -> Result<(), String> {
        self.write_internal(id, data, true)
    }
    fn write_response(&self, id: &str, data: &str) -> Result<(), String> {
        self.write_internal(id, data, false)
    }
    fn write_internal(&self, id: &str, data: &str, human: bool) -> Result<(), String> {
        if data.len() > 256 * 1024 {
            return Err("A terminal input chunk exceeds 256 KiB.".into());
        }
        let session = self.get(id)?;
        if human && !data.is_empty() {
            self.activity.record();
        }
        #[cfg(unix)]
        if let Some(control) = session.control().filter(|_| human) {
            control.lock().map_err(|e| e.to_string())?.manual_input();
        }
        let input = session.input.lock().map_err(|error| error.to_string())?;
        if !*input {
            return Err("The terminal has been closed.".into());
        }
        // An agent may have written while this input waited for the lock.
        #[cfg(unix)]
        if let Some(control) = session.control().filter(|_| human) {
            control.lock().map_err(|e| e.to_string())?.manual_input();
        }
        #[cfg(unix)]
        if session.control().is_some() {
            return session
                .write_bounded(data.as_bytes(), || true)
                .map(|_| ())
                .map_err(|e| {
                    format!(
                        "Terminal input stopped after {} bytes: {:?}",
                        e.written, e.code
                    )
                });
        }
        session
            .service
            .owner_input(session.id, session.epoch, data.as_bytes())
            .map_err(|error| format!("Terminal input failed: {error:?}"))
    }
}

/// Pumps one session's output to the webview and reports its exit after the last chunk.
fn read_output(
    tap: &lomi_terminal::OwnerOutput,
    session: &Arc<Session>,
    sessions: &Weak<Mutex<HashMap<String, Arc<Session>>>>,
    id: &str,
    output: &Channel<Response>,
    exited: &Channel<Exit>,
) {
    let mut code = None;
    // Starts from the size this app gave the session, not a later read that could miss a change.
    let mut size = session.flow.lock().ok().and_then(|flow| flow.owner_size);
    // The view shows a size set elsewhere: a return to this app's own size must be reported too.
    let mut foreign = false;
    while let Some(event) = tap.recv() {
        let bytes = match event {
            OwnerEvent::Data(bytes) => bytes,
            OwnerEvent::Exit(exit) => {
                code = exit;
                break;
            }
        };
        {
            let mut flow = session
                .flow
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            #[cfg(unix)]
            {
                flow.sequence = flow.sequence.saturating_add(1);
                if let Some(control) = &flow.control {
                    if let Ok(mut control) = control.lock() {
                        control.observe_sequence(&bytes, flow.sequence);
                    }
                }
            }
            flow.pending += bytes.len();
            // Another device resized this shared session: tell the view before the output
            // drawn for that size (the channel keeps order). Read under the flow lock, which
            // `resize` holds while it records this app's own size.
            let now = session
                .service
                .state(session.id, session.epoch)
                .ok()
                .map(|state| (state.cols, state.rows));
            if now.is_some() && now != size {
                size = now;
                let reported = now != flow.owner_size || foreign;
                foreign = now != flow.owner_size;
                if reported {
                    if let Some((cols, rows)) = now {
                        #[cfg(debug_assertions)]
                        eprintln!(
                            "lomi: terminal resized elsewhere to {cols}x{rows} (own {:?})",
                            flow.owner_size
                        );
                        let size = format!(r#"{{"cols":{cols},"rows":{rows}}}"#);
                        let _ =
                            output.send(Response::new(tauri::ipc::InvokeResponseBody::Json(size)));
                    }
                }
            }
        }
        if output.send(Response::new(bytes)).is_err() {
            session.stop();
        }
    }
    let code = code.and_then(|code| u32::try_from(code).ok());
    if let Ok(mut flow) = session.flow.lock() {
        flow.closed = true;
    }
    #[cfg(unix)]
    if let Some(control) = session.control() {
        if let Ok(mut control) = control.lock() {
            control.exit(code);
        }
    }
    if let Some(sessions) = sessions.upgrade() {
        if let Ok(mut sessions) = sessions.lock() {
            if sessions
                .get(id)
                .is_some_and(|current| Arc::ptr_eq(current, session))
            {
                sessions.remove(id);
            }
        }
    }
    // Retire the finished session in lomi-terminal.
    let _ = session.service.stop(session.id);
    let _ = exited.send(Exit { code });
    // An ordered EOF marker keeps the exit notice behind all output chunks.
    let _ = output.send(Response::new(Vec::<u8>::new()));
}

#[cfg(unix)]
fn process_parents() -> Result<HashSet<u32>, String> {
    let output = shell::quiet_command("/bin/ps")
        .args(["-A", "-o", "ppid=,stat="])
        .env("LC_ALL", "C")
        .output();
    let output = output.map_err(|error| format!("Cannot check terminal processes: {error}"))?;
    if !output.status.success() {
        return Err("Cannot check terminal processes.".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let parent = fields.next()?.parse().ok()?;
            (!fields.next()?.starts_with('Z')).then_some(parent)
        })
        .collect())
}

#[cfg(windows)]
fn process_parents() -> Result<HashSet<u32>, String> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::{ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE},
        System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        },
    };

    // A native snapshot avoids starting PowerShell and WMI for every close check.
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(format!(
            "Cannot check terminal processes: {}",
            std::io::Error::last_os_error()
        ));
    }
    let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut parents = HashSet::new();
    let mut found = unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut entry) };
    while found != 0 {
        let length = entry
            .szExeFile
            .iter()
            .position(|&character| character == 0)
            .unwrap_or(entry.szExeFile.len());
        let name = String::from_utf16_lossy(&entry.szExeFile[..length]);
        if !name.eq_ignore_ascii_case("conhost.exe")
            && !name.eq_ignore_ascii_case("OpenConsole.exe")
        {
            parents.insert(entry.th32ParentProcessID);
        }
        found = unsafe { Process32NextW(snapshot.as_raw_handle(), &mut entry) };
    }
    let error = std::io::Error::last_os_error();
    if error.raw_os_error() != Some(ERROR_NO_MORE_FILES as i32) {
        return Err(format!("Cannot check terminal processes: {error}"));
    }
    Ok(parents)
}

#[tauri::command]
pub async fn busy_terminals(
    window: Window,
    state: State<'_, Terminals>,
    ids: Vec<String>,
) -> Result<Vec<String>, String> {
    main_window(&window)?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.busy(&ids))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn start_terminal(
    window: Window,
    app: tauri::AppHandle,
    state: State<'_, Terminals>,
    shells: State<'_, Shells>,
    request: StartRequest,
    output: Channel<Response>,
    exited: Channel<Exit>,
) -> Result<Started, String> {
    main_window(&window)?;

    validate_start_request(&request)?;
    let state = state.inner().clone();
    let shells = shells.inner().clone();
    #[cfg(unix)]
    let broker = app.state::<crate::agent_control::Control>().current()?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(unix)]
        {
            if let Some(ticket) = &request.agent_ticket {
                let broker = broker.ok_or("Agent control is unavailable.")?;
                let profile = crate::agent_control::qualified_profile(&shells, &request.profile_id)
                    .ok_or("This shell is not qualified for agent control.")?;
                let operation = ticket.operation_id.clone();
                let nonce = ticket.nonce.clone();
                let generation = request.id.clone();
                let cwd = request.cwd.clone();
                if request.profile_id != profile.id {
                    return Err("Shell profile changed.".into());
                }
                return broker.start_terminal(
                    &operation,
                    &nonce,
                    &generation,
                    &profile,
                    &cwd,
                    |monitor| state.start_control(&shells, request, output, exited, Some(monitor)),
                );
            }
            if broker.is_some_and(|broker| broker.reserved_terminal(&request.id)) {
                return Err("Agent terminal requires its native start ticket.".into());
            }
        }
        #[cfg(not(unix))]
        if request.agent_ticket.is_some() {
            return Err("Agent terminals are not supported on this host.".into());
        }
        state.start(&shells, request, output, exited)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn write_terminal(
    window: Window,
    state: State<'_, Terminals>,
    id: String,
    data: String,
) -> Result<(), String> {
    main_window(&window)?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.write(&id, &data))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn acknowledge_terminal(
    window: Window,
    state: State<'_, Terminals>,
    id: String,
    bytes: usize,
) -> Result<(), String> {
    main_window(&window)?;
    state.acknowledge(&id, bytes);
    Ok(())
}

#[tauri::command]
pub async fn write_terminal_response(
    window: Window,
    state: State<'_, Terminals>,
    id: String,
    data: String,
) -> Result<(), String> {
    main_window(&window)?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.write_response(&id, &data))
        .await
        .map_err(|_| "Terminal response unavailable.")?
}

#[tauri::command]
pub async fn resize_terminal(
    window: Window,
    state: State<'_, Terminals>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    main_window(&window)?;
    let session = state.get(&id)?;
    let (rows, cols) = size(cols, rows)?;
    // ConPTY resize is synchronous and must not block the native event loop.
    tauri::async_runtime::spawn_blocking(move || session.resize(rows, cols))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn close_terminal(
    window: Window,
    state: State<'_, Terminals>,
    id: String,
) -> Result<(), String> {
    main_window(&window)?;
    let state = state.inner().clone();
    let app = window.app_handle().clone();
    let view = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some((session, _)) = state.session_ids(&id) {
            if let Err(error) = crate::shared_host::close_shared_session(&app, &view, session) {
                eprintln!("lomi: shared terminal close: {error}");
            }
        }
        state.close(&id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn reset_terminals(window: Window, state: State<'_, Terminals>) -> Result<(), String> {
    main_window(&window)?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.stop_all();
        Ok::<(), String>(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn quote_paths(
    window: Window,
    shells: State<'_, Shells>,
    profile_id: String,
    paths: Vec<String>,
) -> Result<String, String> {
    main_window(&window)?;
    let profile = shells
        .profiles
        .iter()
        .find(|profile| profile.id == profile_id)
        .cloned()
        .ok_or("Unknown terminal environment.")?;
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .iter()
            .map(|path| {
                let path = if let Some(distro) = &profile.distro {
                    shell::wsl_path(distro, path)?
                } else {
                    path.clone()
                };
                shell::quote(&path, &profile.kind)
            })
            .collect::<Result<Vec<_>, _>>()
            .map(|paths| paths.join(" "))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TerminalContext {
    cwd: Option<String>,
    foreground_program: Option<String>,
    title_cli: Option<crate::cli_titles::TitleProcess>,
    agent_controlled: bool,
}

#[tauri::command]
pub async fn take_terminal_control(
    window: Window,
    state: State<'_, Terminals>,
    id: String,
) -> Result<(), String> {
    main_window(&window)?;
    let session = state.get(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(unix)]
        if let Some(control) = session.control() {
            control
                .lock()
                .map_err(|_| "Terminal control unavailable")?
                .manual_input();
        }
        #[cfg(not(unix))]
        let _ = session;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

impl Session {
    fn context(&self) -> TerminalContext {
        #[allow(unused_mut)]
        let mut context = TerminalContext::default();
        #[cfg(unix)]
        {
            context.agent_controlled = self
                .control()
                .and_then(|c| c.lock().ok().map(|c| c.lease().is_some()))
                .unwrap_or(false);
        }
        #[cfg(target_os = "linux")]
        if let Some(pid) = self.pid {
            context.cwd = std::fs::read_link(format!("/proc/{pid}/cwd"))
                .ok()
                .map(|path| path.to_string_lossy().into_owned());
        }
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        {
            context.foreground_program = self.foreground_program();
            context.title_cli = self.title_process();
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        let _ = &self.pid;
        context
    }
}

impl Terminals {
    fn contexts_with(
        &self,
        mut inspect: impl FnMut(&Session) -> TerminalContext,
    ) -> Result<HashMap<String, TerminalContext>, String> {
        let sessions: HashMap<_, _> = self
            .sessions
            .lock()
            .map_err(|error| error.to_string())?
            .iter()
            .filter(|(_, session)| session.profile.distro.is_none())
            .map(|(id, session)| (id.clone(), session.clone()))
            .collect();
        let mut contexts = HashMap::new();
        for (id, session) in &sessions {
            let context = inspect(session);
            if !session
                .flow
                .lock()
                .map_err(|error| error.to_string())?
                .closed
            {
                contexts.insert(id.clone(), context);
            }
        }
        // A close or restart can replace a session while process inspection runs.
        // Only publish contexts for the exact sessions still in the registry.
        let current = self.sessions.lock().map_err(|error| error.to_string())?;
        contexts.retain(|id, _| {
            current.get(id).is_some_and(|live| {
                sessions
                    .get(id)
                    .is_some_and(|snapshot| Arc::ptr_eq(live, snapshot))
            })
        });
        Ok(contexts)
    }
}

#[tauri::command]
pub async fn terminal_contexts(
    window: Window,
    state: State<'_, Terminals>,
) -> Result<HashMap<String, TerminalContext>, String> {
    main_window(&window)?;
    let state = state.inner().clone();
    // Process discovery and CLI title reads can be slow; keep them off the
    // native event loop and outside the terminal registry lock.
    tauri::async_runtime::spawn_blocking(move || state.contexts_with(Session::context))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(all(test, unix))]
mod local_runtime_tests {
    use super::*;
    use std::sync::mpsc::{self, Receiver};
    use tauri::ipc::InvokeResponseBody;

    enum Event {
        Output(Vec<u8>),
        Size(String),
        Exited(Option<u32>),
    }

    struct LocalTerminal {
        terminals: Terminals,
        events: Receiver<Event>,
        _directory: tempfile::TempDir,
    }

    impl Drop for LocalTerminal {
        fn drop(&mut self) {
            self.terminals.stop_all();
        }
    }

    fn start_local_shell() -> LocalTerminal {
        start_shell(Terminals::default(), None, 80, 24)
    }

    fn start_shell(
        terminals: Terminals,
        attach: Option<AttachSession>,
        cols: u16,
        rows: u16,
    ) -> LocalTerminal {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let cwd = root.to_str().unwrap().to_owned();
        let profile = Profile {
            id: "local-test-shell".into(),
            name: "Local test shell".into(),
            kind: "sh".into(),
            program: "/bin/sh".into(),
            distro: None,
            home: cwd.clone(),
        };
        let shells = Shells {
            profiles: vec![profile],
            integration: root.join("shell-integration"),
        };
        let (sender, events) = mpsc::channel();
        let output_sender = sender.clone();
        let output = Channel::<Response>::new(move |body| {
            // JSON messages report a size another device set; output stays binary.
            let _ = output_sender.send(match body {
                InvokeResponseBody::Raw(bytes) => Event::Output(bytes),
                InvokeResponseBody::Json(json) => Event::Size(json),
            });
            Ok(())
        });
        let exited = Channel::<Exit>::new(move |body| {
            let InvokeResponseBody::Json(json) = body else {
                panic!("Terminal exit must carry its status");
            };
            let value: serde_json::Value = serde_json::from_str(&json).unwrap();
            let code = value["code"].as_u64().map(|code| code as u32);
            let _ = sender.send(Event::Exited(code));
            Ok(())
        });
        let started = terminals
            .start_control(
                &shells,
                StartRequest {
                    id: "local-terminal".into(),
                    profile_id: "local-test-shell".into(),
                    cwd: cwd.clone(),
                    cols,
                    rows,
                    agent_ticket: None,
                    cli_launch: None,
                    attach,
                },
                output,
                exited,
                None,
            )
            .unwrap();
        assert_eq!(started.cwd, cwd);
        assert_eq!(started.profile_id, "local-test-shell");
        LocalTerminal {
            terminals,
            events,
            _directory: directory,
        }
    }

    fn drain(terminal: &LocalTerminal) -> (Vec<u8>, Option<u32>) {
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut output = Vec::new();
        let mut eof = false;
        let mut exit = None;
        loop {
            let event = terminal
                .events
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .expect("The local PTY did not finish");
            match event {
                Event::Output(bytes) if bytes.is_empty() => eof = true,
                Event::Output(bytes) => {
                    assert!(!eof, "Output arrived after EOF");
                    terminal
                        .terminals
                        .acknowledge("local-terminal", bytes.len());
                    output.extend(bytes);
                    assert!(output.len() < 1024 * 1024);
                }
                // Kept in order with the output, as the view receives it.
                Event::Size(json) => output.extend(format!("<size {json}>").into_bytes()),
                Event::Exited(code) => {
                    assert!(exit.is_none(), "The exit status was sent twice");
                    exit = Some(code);
                }
            }
            if eof {
                if let Some(code) = exit {
                    return (output, code);
                }
            }
        }
    }

    #[test]
    fn local_pty_streams_input_resizes_and_drains_without_a_host() {
        let terminal = start_local_shell();
        assert!(terminal
            .terminals
            .contexts_with(Session::context)
            .unwrap()
            .contains_key("local-terminal"));
        let (rows, cols) = size(101, 41).unwrap();
        terminal
            .terminals
            .get("local-terminal")
            .unwrap()
            .resize(rows, cols)
            .unwrap();
        terminal
            .terminals
            .write(
                "local-terminal",
                "stty size; printf '\\114\\117\\115\\111\\055\\114\\117\\103\\101\\114\\055\\117\\113\\n'; i=0; while [ \"$i\" -lt 5000 ]; do printf '0123456789abcdef0123456789abcdef\\n'; i=$((i+1)); done; exit 7\n",
            )
            .unwrap();
        let (bytes, code) = drain(&terminal);
        let output = String::from_utf8_lossy(&bytes);
        assert!(output.contains("41 101"));
        assert!(output.contains("LOMI-LOCAL-OK"));
        assert!(bytes.len() > lomi_terminal::OWNER_HIGH_WATER);
        assert_eq!(code, Some(7));
        assert!(terminal.terminals.get("local-terminal").is_err());
    }

    #[test]
    fn a_pane_one_cell_high_or_wide_runs_at_the_smallest_size() {
        // A large font in a low pane fits one row, but lomi-terminal needs two.
        let terminal = start_shell(Terminals::default(), None, 80, 1);
        let (id, epoch) = terminal.terminals.session_ids("local-terminal").unwrap();
        let state = terminal.terminals.service().state(id, epoch).unwrap();
        assert_eq!((state.cols, state.rows), (80, 2));
        let (rows, cols) = size(1, 24).unwrap();
        terminal
            .terminals
            .get("local-terminal")
            .unwrap()
            .resize(rows, cols)
            .unwrap();
        terminal
            .terminals
            .write("local-terminal", "stty size; exit 0\n")
            .unwrap();
        let (bytes, code) = drain(&terminal);
        let output = String::from_utf8_lossy(&bytes);
        assert!(output.contains("24 2"), "{output}");
        // The raised size is this app's own, not one another device set.
        assert!(!output.contains("<size"), "{output}");
        assert_eq!(code, Some(0));
    }

    #[test]
    fn only_a_size_another_device_set_is_reported_before_its_output() {
        let terminal = start_local_shell();
        let (rows, cols) = size(101, 41).unwrap();
        let local = terminal.terminals.get("local-terminal").unwrap();
        local.resize(rows, cols).unwrap();
        terminal
            .terminals
            .write("local-terminal", "echo OWN-SIZE\n")
            .unwrap();
        // The embedded Host resizes the same session for a remote device.
        let (id, epoch) = terminal.terminals.session_ids("local-terminal").unwrap();
        terminal
            .terminals
            .service()
            .owner_resize(id, epoch, 30, 90)
            .unwrap();
        terminal
            .terminals
            .write("local-terminal", "stty size; exit 0\n")
            .unwrap();
        let (bytes, _) = drain(&terminal);
        let output = String::from_utf8_lossy(&bytes);
        assert_eq!(output.matches("<size").count(), 1, "{output}");
        let reported = output.find(r#"<size {"cols":90,"rows":30}>"#).unwrap();
        assert!(reported < output.rfind("30 90").unwrap(), "{output}");
    }

    #[test]
    fn a_return_to_the_own_size_after_another_device_is_reported() {
        let terminal = start_local_shell();
        let (rows, cols) = size(101, 41).unwrap();
        terminal
            .terminals
            .get("local-terminal")
            .unwrap()
            .resize(rows, cols)
            .unwrap();
        let (id, epoch) = terminal.terminals.session_ids("local-terminal").unwrap();
        let service = terminal.terminals.service();
        service.owner_resize(id, epoch, 30, 90).unwrap();
        terminal
            .terminals
            .write("local-terminal", "stty size\n")
            .unwrap();
        // Wait until the foreign size was drawn, then the other device goes back to this size.
        let mut seen = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(15);
        while !String::from_utf8_lossy(&seen).contains("30 90") {
            match terminal
                .events
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .expect("no foreign size output")
            {
                Event::Output(bytes) => {
                    terminal
                        .terminals
                        .acknowledge("local-terminal", bytes.len());
                    seen.extend(bytes);
                }
                Event::Size(json) => seen.extend(format!("<size {json}>").into_bytes()),
                Event::Exited(_) => panic!("exited early"),
            }
        }
        service.owner_resize(id, epoch, 41, 101).unwrap();
        terminal
            .terminals
            .write("local-terminal", "stty size; exit 0\n")
            .unwrap();
        let (bytes, _) = drain(&terminal);
        seen.extend(bytes);
        let output = String::from_utf8_lossy(&seen);
        let back = output
            .find(r#"<size {"cols":101,"rows":41}>"#)
            .expect(&output);
        assert!(back < output.rfind("41 101").unwrap(), "{output}");
    }

    #[test]
    fn closing_a_local_terminal_retires_its_session_without_host_ipc() {
        let terminal = start_local_shell();
        terminal.terminals.close("local-terminal").unwrap();
        let _ = drain(&terminal);
        assert!(terminal.terminals.get("local-terminal").is_err());
        assert!(terminal.terminals.sessions.lock().unwrap().is_empty());
    }

    #[test]
    fn a_tab_attaches_to_a_session_another_device_opened() {
        // The embedded Host spawned this session in the shared service; no tab shows it yet.
        let terminals = Terminals::default();
        let (id, epoch) = fresh_ids();
        let spawn = lomi_terminal::SpawnProfile {
            executable: "/bin/sh".into(),
            args: vec![],
            cwd: std::env::temp_dir().canonicalize().unwrap(),
            environment: vec![("PATH".into(), "/usr/bin:/bin".into())],
            shell_integration: None,
            rows: 24,
            cols: 80,
            history: 0,
        };
        terminals.service().spawn(id, epoch, &spawn).unwrap();
        assert!(!terminals.shows(id));
        let terminal = start_shell(
            terminals.clone(),
            Some(AttachSession {
                session_id: id,
                session_epoch: epoch,
            }),
            80,
            24,
        );
        assert!(terminals.shows(id));
        terminal
            .terminals
            .write("local-terminal", "echo ATTACHED-OK; exit 3\n")
            .unwrap();
        let (bytes, code) = drain(&terminal);
        assert!(String::from_utf8_lossy(&bytes).contains("ATTACHED-OK"));
        assert_eq!(code, Some(3));
    }
}
