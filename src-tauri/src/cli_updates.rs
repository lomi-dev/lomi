//! Detects outdated agent CLIs. Only package names (npm, PyPI) leave the
//! machine; Homebrew freshness comes from brew's local state. Updating is
//! always a user-initiated command in a visible terminal.
use crate::{
    cli_catalog::{TitleCli, CATALOG},
    cli_launch,
    files::main_window,
    terminal::Shells,
};
use futures_util::future::join_all;
use lomi_cli_usage::catalog::Releases;
use serde::Serialize;
use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{State, Window};
use tokio::{io::AsyncReadExt, process::Command};

const CACHE_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const TIMEOUT: Duration = Duration::from_secs(5);
const BREW_TIMEOUT: Duration = Duration::from_secs(20);
const RESPONSE_LIMIT: usize = 8 * 1024 * 1024;

const PLATFORM: &str = match (cfg!(target_os = "macos"), cfg!(windows)) {
    (true, _) if cfg!(target_arch = "aarch64") => "darwin_arm64",
    (true, _) => "darwin_amd64",
    (_, true) => "windows_amd64",
    _ if cfg!(target_arch = "aarch64") => "linux_arm64",
    _ => "linux_amd64",
};
static CACHE: Mutex<Option<(Instant, Vec<CliUpdate>)>> = Mutex::new(None);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliUpdate {
    cli: TitleCli,
    name: String,
    installed: String,
    latest: String,
    /// None when the installer is unknown: the user updates it themselves.
    command: Option<String>,
}

#[tauri::command]
pub async fn check_cli_updates(
    window: Window,
    shells: State<'_, Shells>,
    force: Option<bool>,
) -> Result<Vec<CliUpdate>, String> {
    main_window(&window)?;
    if !force.unwrap_or(false) {
        if let Some((at, found)) = &*CACHE.lock().unwrap() {
            if at.elapsed() < CACHE_TTL {
                return Ok(found.clone());
            }
        }
    }
    let shells = shells.inner().clone();
    let paths = tauri::async_runtime::spawn_blocking(move || {
        cli_launch::installed_local_cli_paths(&shells)
    })
    .await
    .map_err(|error| error.to_string())??;
    let (found, complete) = collect(&client()?, paths).await;
    // A failed lookup must not hide updates for the whole cache period.
    if complete {
        *CACHE.lock().unwrap() = Some((Instant::now(), found.clone()));
    }
    Ok(found)
}

fn client() -> Result<reqwest::Client, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(TIMEOUT)
        .user_agent("Lomi")
        .build()
        .map_err(|error| error.to_string())
}

/// Checks every supported installed CLI; the flag is false after a transient failure.
async fn collect(
    client: &reqwest::Client,
    paths: HashMap<TitleCli, PathBuf>,
) -> (Vec<CliUpdate>, bool) {
    // At most one task per table entry, so concurrency is bounded by the table.
    let targets = join_all(CATALOG.iter().filter_map(|entry| {
        let path = paths.get(&entry.cli)?.clone();
        Some(async move {
            let canonical = tokio::fs::canonicalize(&path).await.ok()?;
            if other_build(entry.releases, &canonical) {
                return None;
            }
            let method = install_method(entry.cli, &canonical);
            Some((entry.cli, path, method))
        })
    }))
    .await
    .into_iter()
    .flatten()
    .collect::<Vec<_>>();
    // One `brew outdated` per Homebrew prefix covers all of its CLIs.
    let brews = targets
        .iter()
        .filter_map(|target| match &target.2 {
            Method::Brew { brew, .. } if brew.is_file() => Some(brew.clone()),
            _ => None,
        })
        .collect::<HashSet<_>>();
    let outdated = join_all(brews.into_iter().map(|brew| async move {
        let result = brew_outdated(&brew).await;
        (brew, result)
    }))
    .await
    .into_iter()
    .collect::<HashMap<_, _>>();
    let results = join_all(
        targets
            .iter()
            .map(|(cli, path, method)| check_one(client, &outdated, *cli, path, method)),
    )
    .await;
    let mut found = Vec::new();
    let mut complete = true;
    for result in results {
        match result {
            Ok(update) => found.extend(update),
            Err(_) => complete = false,
        }
    }
    (found, complete)
}

/// Err means a transient failure worth retrying; Ok(None) means nothing to offer.
async fn check_one(
    client: &reqwest::Client,
    outdated: &HashMap<PathBuf, Result<Outdated, String>>,
    cli: TitleCli,
    path: &Path,
    method: &Method,
) -> Result<Option<CliUpdate>, String> {
    let version = installed_version(path).await;
    let update = |installed: String, latest: String, command: Option<String>| CliUpdate {
        cli,
        name: cli.name().to_owned(),
        installed,
        latest,
        command,
    };
    if let Method::Brew { cask, name, brew } = method {
        let Some(result) = outdated.get(brew) else {
            return Ok(None);
        };
        let list = result.as_ref().map_err(Clone::clone)?;
        let entries = if *cask { &list.casks } else { &list.formulae };
        let Some((installed, current)) = entries.get(name) else {
            return Ok(None);
        };
        let command = if *cask {
            format!("brew upgrade --cask {name}")
        } else {
            format!("brew upgrade {name}")
        };
        return Ok(Some(update(
            version.unwrap_or_else(|| installed.clone()),
            current.clone(),
            Some(command),
        )));
    }
    let (Method::Run(command), Some(source)) = (method, cli.spec().releases) else {
        return Ok(None);
    };
    let Some(installed) = version else {
        return Ok(None);
    };
    let latest = latest_version(client, source).await?;
    Ok(is_newer(&installed, &latest).then(|| update(installed, latest, command.clone())))
}

/// Runs a command with bounded output and time; the child is killed on drop.
async fn output_of(mut command: Command, limit: u64, timeout: Duration) -> Option<Vec<u8>> {
    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    let mut child = command.spawn().ok()?;
    let mut stdout = child.stdout.take()?.take(limit);
    let mut output = Vec::new();
    tokio::time::timeout(timeout, stdout.read_to_end(&mut output))
        .await
        .ok()?
        .ok()?;
    Some(output)
}

async fn installed_version(path: &Path) -> Option<String> {
    let mut command = Command::new(path);
    command.arg("--version");
    // Node-based shims find `node` next to themselves in nvm/Homebrew layouts.
    if let Some(dir) = path.parent() {
        let mut dirs = vec![dir.to_path_buf()];
        dirs.extend(std::env::split_paths(
            &std::env::var_os("PATH").unwrap_or_default(),
        ));
        if let Ok(joined) = std::env::join_paths(dirs) {
            command.env("PATH", joined);
        }
    }
    let output = output_of(command, 4096, TIMEOUT).await?;
    let text = String::from_utf8_lossy(&output);
    parse_version(&text).map(|nums| join(&nums))
}

async fn fetch(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    let mut response = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("{url}: {}", response.status()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        body.extend_from_slice(&chunk);
        if body.len() > RESPONSE_LIMIT {
            return Err("The version feed response is too large.".into());
        }
    }
    Ok(body)
}

async fn latest_version(client: &reqwest::Client, source: Releases) -> Result<String, String> {
    let json = |body: &[u8]| serde_json::from_slice::<serde_json::Value>(body);
    let missing = || "The version feed has no version.".to_owned();
    match source {
        Releases::Npm(package) => {
            let body = fetch(
                client,
                &format!("https://registry.npmjs.org/{package}/latest"),
            )
            .await?;
            let value = json(&body).map_err(|e| e.to_string())?;
            value["version"]
                .as_str()
                .map(str::to_owned)
                .ok_or_else(missing)
        }
        Releases::Pypi(package) => {
            let body = fetch(client, &format!("https://pypi.org/pypi/{package}/json")).await?;
            let value = json(&body).map_err(|e| e.to_string())?;
            value["info"]["version"]
                .as_str()
                .map(str::to_owned)
                .ok_or_else(missing)
        }
        Releases::Github(repository) => {
            // The page redirects to `/releases/tag/<tag>`; its API is limited per address.
            let url = format!("https://github.com/{repository}/releases/latest");
            let response = client.head(url).send().await.map_err(|e| e.to_string())?;
            response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|location| location.to_str().ok()?.rsplit_once("/releases/tag/"))
                .and_then(|(_, tag)| parse_version(tag))
                .map(|nums| join(&nums))
                .ok_or_else(missing)
        }
        Releases::Feed(url) => {
            let body = fetch(client, &url.replace("{platform}", PLATFORM)).await?;
            let text = match json(&body) {
                Ok(value) => value["version"].as_str().unwrap_or_default().to_owned(),
                Err(_) => String::from_utf8_lossy(&body).into_owned(),
            };
            parse_version(&text)
                .map(|nums| join(&nums))
                .ok_or_else(missing)
        }
    }
}

/// First dotted-numeric version with at least three parts, covering semver
/// ("0.172.0") and calendar ("2026.11.10") forms. Suffixes are ignored.
fn parse_version(text: &str) -> Option<Vec<u64>> {
    text.split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .find_map(|token| {
            let parts = token
                .trim_matches('.')
                .split('.')
                .map(|part| part.parse().ok())
                .collect::<Option<Vec<u64>>>()?;
            (parts.len() >= 3).then_some(parts)
        })
}

fn join(nums: &[u64]) -> String {
    nums.iter()
        .map(u64::to_string)
        .collect::<Vec<_>>()
        .join(".")
}

fn compare(a: &[u64], b: &[u64]) -> Ordering {
    (0..a.len().max(b.len()))
        .map(|i| {
            a.get(i)
                .copied()
                .unwrap_or(0)
                .cmp(&b.get(i).copied().unwrap_or(0))
        })
        .find(|ordering| ordering.is_ne())
        .unwrap_or(Ordering::Equal)
}

fn is_newer(installed: &str, latest: &str) -> bool {
    matches!(
        (parse_version(installed), parse_version(latest)),
        (Some(old), Some(new)) if compare(&new, &old) == Ordering::Greater
    )
}

enum Method {
    Brew {
        cask: bool,
        name: String,
        brew: PathBuf,
    },
    /// Update command, or None when the installer is unknown.
    Run(Option<String>),
}

/// Names that reach a command line come from install paths, so keep them tame.
fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-@+".contains(c))
}

/// Whether the release source describes another build than this one: a vendor feed does not
/// describe a package from a registry, nor a package the one that replaced it.
fn other_build(releases: Option<Releases>, canonical: &Path) -> bool {
    let path = canonical.to_string_lossy();
    match releases {
        Some(Releases::Feed(_) | Releases::Github(_)) => canonical
            .iter()
            .any(|part| part == "node_modules" || part == "site-packages"),
        Some(Releases::Npm(package)) => {
            path.contains("/node_modules/")
                && !path.contains("/Cellar/")
                && !path.contains(&format!("/node_modules/{package}/"))
        }
        _ => false,
    }
}

/// Maps the canonical install location to its update mechanism.
fn install_method(cli: TitleCli, canonical: &Path) -> Method {
    let entry = cli.spec();
    let path = canonical.to_string_lossy();
    for (marker, cask) in [("/Cellar/", false), ("/Caskroom/", true)] {
        if let Some((prefix, rest)) = path.split_once(marker) {
            let name = rest.split('/').next().unwrap_or_default();
            if safe_name(name) {
                return Method::Brew {
                    cask,
                    name: name.to_owned(),
                    brew: Path::new(prefix).join("bin/brew"),
                };
            }
        }
    }
    let segment = |marker: &str| {
        path.split_once(marker)
            .and_then(|(_, rest)| rest.split('/').next())
            .filter(|name| safe_name(name))
    };
    let self_update = || Method::Run(entry.self_update.map(str::to_owned));
    if entry.native_install.iter().any(|part| path.contains(part)) {
        return self_update();
    }
    if let Some(name) = segment("/pipx/venvs/") {
        return Method::Run(Some(format!("pipx upgrade {name}")));
    }
    if let Some(name) = segment("/uv/tools/") {
        return Method::Run(Some(format!("uv tool upgrade {name}")));
    }
    if let Some(Releases::Npm(package)) = entry.releases {
        // pnpm and bun globals also live under node_modules, so test them first.
        if path.contains("/pnpm/global/") {
            return Method::Run(Some(format!("pnpm add -g {package}@latest")));
        }
        if path.contains("/.bun/install/global/") {
            return Method::Run(Some(format!("bun add -g {package}@latest")));
        }
        if path.contains("/node_modules/") {
            return Method::Run(Some(format!("npm install -g {package}@latest")));
        }
    }
    self_update()
}

/// Outdated Homebrew packages by name: (installed, current) versions.
#[derive(Clone, Default)]
struct Outdated {
    formulae: HashMap<String, (String, String)>,
    casks: HashMap<String, (String, String)>,
}

async fn brew_outdated(brew: &Path) -> Result<Outdated, String> {
    let mut command = Command::new(brew);
    command
        .args(["outdated", "--json=v2"])
        .env("HOMEBREW_NO_AUTO_UPDATE", "1")
        .env("HOMEBREW_NO_ANALYTICS", "1");
    // The exit status is not trusted: only parseable output counts.
    let output = output_of(command, 4 * 1024 * 1024, BREW_TIMEOUT)
        .await
        .ok_or("Cannot run brew outdated.")?;
    parse_outdated(&output)
}

fn parse_outdated(json: &[u8]) -> Result<Outdated, String> {
    let value: serde_json::Value = serde_json::from_slice(json).map_err(|e| e.to_string())?;
    let section = |key: &str| {
        value[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|entry| {
                let name = entry["name"].as_str()?.to_owned();
                let current = entry["current_version"].as_str()?.to_owned();
                let installed = match &entry["installed_versions"] {
                    serde_json::Value::String(version) => version.clone(),
                    serde_json::Value::Array(list) => list.first()?.as_str()?.to_owned(),
                    _ => String::new(),
                };
                Some((name, (installed, current)))
            })
            .collect()
    };
    Ok(Outdated {
        formulae: section("formulae"),
        casks: section("casks"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(cli: TitleCli, path: &str) -> Option<String> {
        match install_method(cli, Path::new(path)) {
            Method::Run(command) => command,
            Method::Brew { .. } => panic!("unexpected Homebrew install"),
        }
    }

    #[test]
    fn parses_real_version_output() {
        assert_eq!(
            parse_version("2.1.332 (Claude Code)"),
            Some(vec![2, 1, 332])
        );
        assert_eq!(parse_version("codex-cli 0.172.0"), Some(vec![0, 172, 0]));
        assert_eq!(parse_version("0.71.1\n"), Some(vec![0, 71, 1]));
        assert_eq!(parse_version("v1.2.3-beta.1"), Some(vec![1, 2, 3]));
        assert_eq!(parse_version("2026.11.10"), Some(vec![2026, 11, 10]));
        assert_eq!(parse_version("no version"), None);
        assert_eq!(parse_version("1.2"), None);
    }

    #[test]
    fn compares_semver_and_calendar_versions() {
        let newer = is_newer;
        assert!(newer("0.9.9", "0.10.0"));
        assert!(newer("2.1.33", "2.1.332"));
        assert!(newer("2026.11.10", "2026.12.1"));
        assert!(newer("1.2.3", "1.2.3.1"));
        assert!(newer("2.7.2", "2.8.1"));
        assert!(!newer("1.0.0", "1.0.0"));
        assert!(!newer("1.0.0", "1.0.0.0"));
        assert!(!newer("2.0.0", "1.9.9"));
        assert!(newer("1.0.0", "1.0.1-rc.1"));
    }

    #[test]
    fn a_renamed_package_is_not_compared_with_its_successor() {
        let other = |cli: TitleCli, path: &str| other_build(cli.spec().releases, Path::new(path));
        let old = "/usr/local/lib/node_modules/opencode-ai/bin/opencode.exe";
        assert!(other(TitleCli::Opencode, old));
        let new = "/usr/local/lib/node_modules/@opencode/cli/bin/opencode.exe";
        assert!(!other(TitleCli::Opencode, new));
        assert!(!other(
            TitleCli::Opencode,
            "/Users/a/.opencode/bin/opencode"
        ));
        let brew = "/opt/homebrew/Cellar/x/1.0.0/libexec/lib/node_modules/y/a.js";
        assert!(!other(TitleCli::Gemini, brew));
        let npm = "/usr/local/lib/node_modules/@xai-official/grok/bin/grok";
        assert!(other(TitleCli::Grok, npm));
    }

    #[test]
    fn maps_homebrew_installs() {
        let Method::Brew { cask, name, brew } = install_method(
            TitleCli::Gemini,
            Path::new("/opt/homebrew/Cellar/gemini-cli/0.9.0/libexec/lib/node_modules/@google/gemini-cli/a.js"),
        ) else {
            panic!("expected Homebrew");
        };
        assert_eq!((cask, name.as_str()), (false, "gemini-cli"));
        assert_eq!(brew, Path::new("/opt/homebrew/bin/brew"));
        let Method::Brew { cask, name, brew } = install_method(
            TitleCli::Claude,
            Path::new("/usr/local/Caskroom/claude-code/2.1.0/claude"),
        ) else {
            panic!("expected Homebrew");
        };
        assert_eq!((cask, name.as_str()), (true, "claude-code"));
        assert_eq!(brew, Path::new("/usr/local/bin/brew"));
        // npm with Homebrew's node is not a Homebrew-managed package.
        assert_eq!(
            run(
                TitleCli::Gemini,
                "/opt/homebrew/lib/node_modules/@google/gemini-cli/a.js"
            )
            .as_deref(),
            Some("npm install -g @google/gemini-cli@latest")
        );
    }

    #[test]
    fn maps_install_location_to_update_command() {
        let cases = [
            (
                TitleCli::Claude,
                "/Users/a/.local/share/claude/versions/2.1.332",
                "claude update",
            ),
            (
                TitleCli::Codex,
                "/Users/a/.codex/packages/standalone/releases/0.1/codex",
                "codex update",
            ),
            (
                TitleCli::Kimi,
                "/Users/a/.kimi-code/bin/kimi",
                "kimi upgrade",
            ),
            (
                TitleCli::Opencode,
                "/Users/a/.opencode/bin/opencode",
                "opencode upgrade",
            ),
            (
                TitleCli::Gemini,
                "/usr/local/lib/node_modules/@google/gemini-cli/dist/index.js",
                "npm install -g @google/gemini-cli@latest",
            ),
            (
                TitleCli::Gemini,
                "/Users/a/Library/pnpm/global/5/node_modules/@google/gemini-cli/a.js",
                "pnpm add -g @google/gemini-cli@latest",
            ),
            (
                TitleCli::Gemini,
                "/Users/a/.bun/install/global/node_modules/@google/gemini-cli/a.js",
                "bun add -g @google/gemini-cli@latest",
            ),
        ];
        for (cli, path, command) in cases {
            assert_eq!(run(cli, path).as_deref(), Some(command), "{path}");
        }
        assert_eq!(
            run(
                TitleCli::Vibe,
                "/Users/a/.local/pipx/venvs/mistral-vibe/bin/vibe"
            )
            .as_deref(),
            Some("pipx upgrade mistral-vibe")
        );
        assert_eq!(
            run(
                TitleCli::Vibe,
                "/Users/a/.local/share/uv/tools/mistral-vibe/bin/vibe"
            )
            .as_deref(),
            Some("uv tool upgrade mistral-vibe")
        );
        assert_eq!(
            run(TitleCli::Pi, "/Users/a/.pi/agent/bin/pi").as_deref(),
            Some("pi update")
        );
        assert_eq!(run(TitleCli::Crush, "/Users/a/bin/crush"), None);
        assert_eq!(run(TitleCli::Vibe, "/Users/a/bin/vibe"), None);
        assert_eq!(run(TitleCli::Vibe, "/x/pipx/venvs/a;rm/bin/vibe"), None);
    }

    #[test]
    fn parses_brew_outdated_json() {
        let json = br#"{"formulae":[{"name":"gemini-cli","installed_versions":["0.9.0"],"current_version":"0.10.0"}],
            "casks":[{"name":"claude-code","installed_versions":"2.1.0","current_version":"2.2.0"}]}"#;
        let outdated = parse_outdated(json).unwrap();
        assert_eq!(
            outdated.formulae["gemini-cli"],
            ("0.9.0".to_owned(), "0.10.0".to_owned())
        );
        assert_eq!(
            outdated.casks["claude-code"],
            ("2.1.0".to_owned(), "2.2.0".to_owned())
        );
        assert!(parse_outdated(b"not json").is_err());
        assert!(parse_outdated(b"{}").unwrap().formulae.is_empty());
    }

    /// Real run against this machine: `cargo test cli_updates -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn real_check_of_installed_clis() {
        let paths = CATALOG
            .iter()
            .filter_map(|entry| {
                let found = entry
                    .commands
                    .iter()
                    .find_map(|name| lomi_chat::cli_bin::resolve(name));
                Some((entry.cli, found?))
            })
            .collect::<HashMap<_, _>>();
        for (cli, path) in &paths {
            println!("found {cli:?} at {}", path.display());
        }
        let (found, complete) = collect(&client().unwrap(), paths).await;
        println!("complete: {complete}");
        for update in found {
            println!(
                "{:?}: {} -> {} via {:?}",
                update.cli, update.installed, update.latest, update.command
            );
        }
    }
}
