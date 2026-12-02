//! Pauses system media playback (music players, browser videos) while
//! dictation records, and afterwards resumes only what it paused itself.
//!
//! - Linux: MPRIS2 over the session bus. Every player reporting `Playing` is
//!   paused; resume sends `Play` only to those still `Paused`.
//! - Windows: the system media transport controls (WinRT). Every playing
//!   session is paused, not just the current one; resume plays the same
//!   session objects again if they are still paused.
//! - macOS: no public API controls other apps' playback, so Pause/Play go to
//!   the system Now Playing session through the private MediaRemote
//!   framework, whose state queries return nothing for unentitled apps since
//!   macOS 15.4. Pause is harmless when nothing plays; Play is not (it resumes
//!   a session the user paused, or launches Music.app when none exists). So
//!   Play is sent only when a process demonstrably stopped its audio output
//!   right after our Pause, and has not started it again since.
//!
//! Resuming never starts playback that was not playing when dictation began.

/// Media paused for one dictation session; dropping it resumes that media in
/// the background, so the session moves on to transcription without waiting.
pub struct Paused(Option<platform::Paused>);

impl Paused {
    /// Pauses what is playing now. Errors only mean nothing gets paused.
    pub fn now() -> Self {
        Self(platform::pause())
    }
}

impl Drop for Paused {
    fn drop(&mut self) {
        if let Some(paused) = self.0.take() {
            let _ = std::thread::Builder::new()
                .name("stt-media-resume".into())
                .spawn(move || platform::resume(paused));
        }
    }
}

/// Players apply Pause asynchronously (Edge reports `Paused` a few hundred
/// ms later), so a session that ends right after it starts still sees
/// `Playing`. Resume waits this long for the pause to show before reading
/// `Playing` as the user pressing play again.
#[cfg(any(target_os = "linux", windows))]
const SETTLE: std::time::Duration = std::time::Duration::from_secs(1);

/// Polls `playing` until it is false or `SETTLE` passes; true means still playing.
#[cfg(any(target_os = "linux", windows))]
fn still_playing(mut playing: impl FnMut() -> bool) -> bool {
    let deadline = std::time::Instant::now() + SETTLE;
    while playing() {
        if std::time::Instant::now() >= deadline {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    false
}

#[cfg(target_os = "linux")]
mod platform {
    use std::time::{Duration, Instant};
    use zbus::blocking::{fdo, Connection, Proxy};
    use zbus::names::InterfaceName;

    /// Bus names of the players paused (`org.mpris.MediaPlayer2.spotify`, …).
    pub struct Paused(Vec<String>);

    const PREFIX: &str = "org.mpris.MediaPlayer2.";
    const PATH: &str = "/org/mpris/MediaPlayer2";
    const PLAYER: &str = "org.mpris.MediaPlayer2.Player";
    /// Bus round trips take about a millisecond; a stalled player must not
    /// hold up the microphone.
    const BUDGET: Duration = Duration::from_millis(400);

    pub fn pause() -> Option<Paused> {
        let bus = Connection::session().ok()?;
        let deadline = Instant::now() + BUDGET;
        let mut paused = Vec::new();
        for player in players(&bus).ok()? {
            if Instant::now() >= deadline {
                eprintln!("lomi: media pause ran out of time");
                break;
            }
            match pause_player(&bus, &player) {
                Ok(true) => paused.push(player),
                Ok(false) => {}
                Err(error) => eprintln!("lomi: media pause failed: {error}"),
            }
        }
        (!paused.is_empty()).then_some(Paused(paused))
    }

    pub fn resume(Paused(paused): Paused) {
        let Ok(bus) = Connection::session() else {
            return;
        };
        // A player that quit meanwhile must not be addressed: D-Bus activation
        // would launch it again.
        let alive = players(&bus).unwrap_or_default();
        for player in paused.iter().filter(|p| alive.contains(p)) {
            if let Err(error) = resume_player(&bus, player) {
                eprintln!("lomi: media resume failed: {error}");
            }
        }
    }

    fn players(bus: &Connection) -> zbus::Result<Vec<String>> {
        Ok(fdo::DBusProxy::new(bus)?
            .list_names()?
            .into_iter()
            .map(|name| name.to_string())
            .filter(|name| name.starts_with(PREFIX))
            .collect())
    }

    fn status(properties: &fdo::PropertiesProxy<'_>) -> zbus::Result<String> {
        let value = properties.get(InterfaceName::from_static_str(PLAYER)?, "PlaybackStatus")?;
        Ok(String::try_from(value).unwrap_or_default())
    }

    fn properties<'a>(bus: &Connection, player: &str) -> zbus::Result<fdo::PropertiesProxy<'a>> {
        fdo::PropertiesProxy::builder(bus)
            .destination(player.to_owned())?
            .path(PATH)?
            .build()
    }

    fn pause_player(bus: &Connection, player: &str) -> zbus::Result<bool> {
        let properties = properties(bus, player)?;
        if status(&properties)? != "Playing" {
            return Ok(false);
        }
        // Live streams report CanPause=false and may ignore Pause while still
        // honouring PlayPause; a missing property means pausable.
        let can_pause = properties
            .get(InterfaceName::from_static_str(PLAYER)?, "CanPause")
            .ok()
            .and_then(|value| bool::try_from(value).ok())
            .unwrap_or(true);
        Proxy::new(bus, player, PATH, PLAYER)?
            .call::<_, _, ()>(if can_pause { "Pause" } else { "PlayPause" }, &())?;
        Ok(true)
    }

    fn resume_player(bus: &Connection, player: &str) -> zbus::Result<()> {
        // Only `Paused` resumes: the user may have pressed play already, and
        // Play on `Stopped` would restart the track.
        let properties = properties(bus, player)?;
        super::still_playing(|| status(&properties).is_ok_and(|s| s == "Playing"));
        if status(&properties)? == "Paused" {
            Proxy::new(bus, player, PATH, PLAYER)?.call::<_, _, ()>("Play", &())?;
        }
        Ok(())
    }
}

#[cfg(windows)]
mod platform {
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };

    /// The sessions paused; the objects stay valid while their app runs.
    pub struct Paused(Vec<Session>);

    pub fn pause() -> Option<Paused> {
        let paused = (|| -> windows::core::Result<Vec<Session>> {
            let mut paused = Vec::new();
            for session in Manager::RequestAsync()?.get()?.GetSessions()? {
                if status(&session) == Some(Status::Playing)
                    && session.TryPauseAsync()?.get().unwrap_or(false)
                {
                    paused.push(session);
                }
            }
            Ok(paused)
        })();
        match paused {
            Ok(paused) => (!paused.is_empty()).then_some(Paused(paused)),
            Err(error) => {
                eprintln!("lomi: media pause failed: {error}");
                None
            }
        }
    }

    pub fn resume(Paused(paused): Paused) {
        // A closed app's session errors here and is skipped.
        for session in paused {
            super::still_playing(|| status(&session) == Some(Status::Playing));
            if status(&session) == Some(Status::Paused) {
                let _ = session.TryPlayAsync().and_then(|play| play.get());
            }
        }
    }

    fn status(session: &Session) -> Option<Status> {
        session.GetPlaybackInfo().ok()?.PlaybackStatus().ok()
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::thread::JoinHandle;
    use std::time::Duration;

    /// Resolves to the processes that stopped their audio output after Pause.
    pub struct Paused(JoinHandle<Vec<u32>>);

    /// Notification sounds hold audio output for about their length plus 2 s;
    /// playback this young is not treated as music.
    const MIN_AGE_SECS: u64 = 5;
    /// A paused player releases its output assertion within about 2 s.
    const VERIFY: Duration = Duration::from_secs(3);
    const POLL: Duration = Duration::from_millis(250);
    const PLAY: u32 = 0;
    const PAUSE: u32 = 1;

    pub fn pause() -> Option<Paused> {
        let own = std::process::id();
        let holders: Vec<u32> = audio_out()
            .into_iter()
            .filter(|&(pid, age)| pid != own && age >= MIN_AGE_SECS)
            .map(|(pid, _)| pid)
            .collect();
        if holders.is_empty() || !send(PAUSE) {
            return None;
        }
        // Verified off the session thread so the microphone opens at once.
        let watcher = std::thread::Builder::new()
            .name("stt-media-verify".into())
            .spawn(move || {
                let mut stopped = Vec::new();
                let deadline = std::time::Instant::now() + VERIFY;
                while stopped.len() < holders.len() && std::time::Instant::now() < deadline {
                    std::thread::sleep(POLL);
                    let playing = audio_out();
                    for &pid in &holders {
                        if !stopped.contains(&pid) && !playing.iter().any(|&(p, _)| p == pid) {
                            stopped.push(pid);
                        }
                    }
                }
                stopped
            })
            .ok()?;
        Some(Paused(watcher))
    }

    pub fn resume(Paused(watcher): Paused) {
        let stopped = watcher.join().unwrap_or_default();
        let playing = audio_out();
        // Nothing stopped: there was no playing Now Playing session, and Play
        // would start one. Output again: the user resumed it already. Exited:
        // Play would launch Music.app instead.
        if stopped.is_empty()
            || stopped
                .iter()
                .any(|pid| playing.iter().any(|&(p, _)| p == *pid))
            || !stopped.iter().any(|&pid| alive(pid))
        {
            return;
        }
        send(PLAY);
    }

    fn alive(pid: u32) -> bool {
        i32::try_from(pid).is_ok_and(|pid| unsafe { libc::kill(pid, 0) } == 0)
    }

    /// `MRMediaRemoteSendCommand`, loaded once from the private framework.
    fn send(command: u32) -> bool {
        type SendCommand = unsafe extern "C" fn(u32, *const std::ffi::c_void) -> bool;
        static FUNCTION: std::sync::OnceLock<Option<SendCommand>> = std::sync::OnceLock::new();
        let function = FUNCTION.get_or_init(|| unsafe {
            let library = libc::dlopen(
                c"/System/Library/PrivateFrameworks/MediaRemote.framework/MediaRemote".as_ptr(),
                libc::RTLD_LAZY,
            );
            if library.is_null() {
                return None;
            }
            let symbol = libc::dlsym(library, c"MRMediaRemoteSendCommand".as_ptr());
            (!symbol.is_null())
                .then(|| std::mem::transmute::<*mut libc::c_void, SendCommand>(symbol))
        });
        function.is_some_and(|send| unsafe { send(command, std::ptr::null()) })
    }

    /// (client pid, age in seconds) of coreaudiod's `audio-out` assertions.
    fn audio_out() -> Vec<(u32, u64)> {
        std::process::Command::new("/usr/bin/pmset")
            .args(["-g", "assertions"])
            .output()
            .map(|out| parse(&String::from_utf8_lossy(&out.stdout)))
            .unwrap_or_default()
    }

    /// Rows look like `pid 414(coreaudiod): [0x…] 00:01:33 PreventUserIdle…`,
    /// followed by `Created for PID: 1006.` and `Resources: audio-out …`.
    pub(super) fn parse(text: &str) -> Vec<(u32, u64)> {
        let age = |row: &str| {
            row.split_whitespace().find_map(|word| {
                let mut parts = word.split(':');
                let (h, m, s) = (parts.next()?, parts.next()?, parts.next()?);
                if parts.next().is_some() || word.len() != 8 {
                    return None;
                }
                Some(
                    h.parse::<u64>().ok()? * 3600
                        + m.parse::<u64>().ok()? * 60
                        + s.parse::<u64>().ok()?,
                )
            })
        };
        let mut found = Vec::new();
        // (age, client pid, audio-out) of the coreaudiod row being read.
        let mut current: Option<(u64, Option<u32>, bool)> = None;
        let mut flush = |current: Option<(u64, Option<u32>, bool)>| {
            if let Some((age, Some(pid), true)) = current {
                found.push((pid, age));
            }
        };
        for line in text.lines() {
            let row = line.trim_start();
            if row.starts_with("pid ") && row.contains("): [") {
                flush(current.take());
                // An unreadable age counts as old: pausing real music matters
                // more, and resume checks again.
                current = row
                    .contains("(coreaudiod):")
                    .then(|| (age(row).unwrap_or(u64::MAX), None, false));
            } else if let Some((_, pid, audio_out)) = current.as_mut() {
                if let Some(rest) = row.strip_prefix("Created for PID:") {
                    *pid = rest.trim().trim_end_matches('.').parse().ok();
                } else if row.starts_with("Resources:") && row.contains("audio-out") {
                    *audio_out = true;
                }
            }
        }
        flush(current);
        found
    }
}

#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
mod platform {
    pub struct Paused;
    pub fn pause() -> Option<Paused> {
        None
    }
    pub fn resume(_: Paused) {}
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::platform::parse;

    #[test]
    fn reads_audio_out_holders_and_ages() {
        let text = "Listed by owning process:
   pid 345(powerd): [0x01] 01:41:31 PreventUserIdleSystemSleep named: \"x\"
   pid 414(coreaudiod): [0x02] 00:01:33 PreventUserIdleSystemSleep named: \"out\"
\tCreated for PID: 1006.
\tResources: audio-out 30-7A:output
   pid 414(coreaudiod): [0x03] 00:00:42 PreventUserIdleSystemSleep named: \"in\"
\tCreated for PID: 555.
\tResources: audio-in BuiltInMicrophoneDevice
   pid 414(coreaudiod): [0x04] 00:00:00 PreventUserIdleSystemSleep named: \"ding\"
\tCreated for PID: 73379.
\tResources: audio-out BuiltInSpeakerDevice";
        assert_eq!(parse(text), vec![(1006, 93), (73379, 0)]);
        assert!(parse("No kernel assertions.").is_empty());
    }
}

#[cfg(all(test, any(target_os = "linux", windows)))]
mod tests {
    #[test]
    fn waits_for_a_late_pause_but_not_forever() {
        let mut polls = 0;
        assert!(!super::still_playing(|| {
            polls += 1;
            polls < 4
        }));
        assert!(super::still_playing(|| true));
    }
}
