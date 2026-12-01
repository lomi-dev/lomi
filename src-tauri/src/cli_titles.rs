pub use crate::cli_catalog::TitleCli;
use crate::cli_config::{read, revision};
use crate::{files::main_window, terminal::Terminals};
#[cfg(target_os = "linux")]
use lomi_cli_usage::process::process_environment;
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub use lomi_cli_usage::process::process_in_group;
use lomi_cli_usage::process::LIMIT;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use lomi_cli_usage::process::{cli_arguments, environment_path, environment_value};
#[cfg(target_os = "macos")]
use lomi_cli_usage::process::{macos_process, parse_process_args};
pub use lomi_cli_usage::process::{usage_process_paths, TitleProcess};
use serde::Serialize;
use serde_json::{json, Value};
#[cfg(target_os = "linux")]
use std::fs;
use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{State, Window};
use toml_edit::{Array, DocumentMut, Item, Table};

#[derive(Default)]
pub struct CliTitleConfig(pub(crate) Mutex<()>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TitleSetup {
    cli: TitleCli,
    path: String,
    revision: Option<String>,
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn resolved_config_path(directory: &Path, filename: &str) -> Result<PathBuf, String> {
    if !directory.is_absolute() {
        return Err("CLI configuration setup requires an absolute configuration directory.".into());
    }
    let mut ancestor = directory;
    let mut missing = Vec::new();
    while !ancestor.try_exists().map_err(|error| error.to_string())? {
        missing.push(
            ancestor
                .file_name()
                .ok_or("Invalid CLI configuration directory.")?,
        );
        ancestor = ancestor
            .parent()
            .ok_or("Invalid CLI configuration directory.")?;
    }
    let mut path = ancestor.canonicalize().map_err(|error| error.to_string())?;
    for component in missing.iter().rev() {
        path.push(component);
    }
    path.push(filename);
    match path.symlink_metadata() {
        Ok(_) => path.canonicalize().map_err(|error| error.to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(path),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn title_configuration_from_environment(
    cli: TitleCli,
    entries: &[&[u8]],
) -> Result<(PathBuf, bool), String> {
    let home = environment_path(environment_value(entries, b"HOME="));
    let path_variable = |name| environment_path(environment_value(entries, name));
    let (directory, filename) = match cli {
        TitleCli::Codex => (
            path_variable(b"CODEX_HOME=").or_else(|| home.map(|home| home.join(".codex"))),
            "config.toml",
        ),
        TitleCli::Agy => (
            home.map(|home| home.join(".gemini/antigravity-cli")),
            "settings.json",
        ),
        TitleCli::Cursor => (
            path_variable(b"CURSOR_CONFIG_DIR=")
                .or_else(|| path_variable(b"XDG_CONFIG_HOME=").map(|home| home.join("cursor")))
                .or_else(|| home.map(|home| home.join(".cursor"))),
            "cli-config.json",
        ),
        TitleCli::Claude => (
            path_variable(b"CLAUDE_CONFIG_DIR=").or_else(|| home.map(|home| home.join(".claude"))),
            "settings.json",
        ),
        TitleCli::Gemini => (
            path_variable(b"GEMINI_CLI_HOME=")
                .or(home)
                .map(|home| home.join(".gemini")),
            "settings.json",
        ),
        TitleCli::Qwen => {
            return crate::cli_mcp::configuration_path(cli, entries).map(|path| (path, false))
        }
        _ => return Err("Automatic title configuration is not available for this CLI.".into()),
    };
    let directory = directory.ok_or("Cannot locate the running CLI configuration directory.")?;
    let path = resolved_config_path(&directory, filename)?;
    let disabled = environment_value(entries, b"CLAUDE_CODE_DISABLE_TERMINAL_TITLE=")
        .is_some_and(|value| truthy(&String::from_utf8_lossy(value)));
    Ok((path, disabled))
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn mcp_configuration_from_environment(cli: TitleCli, entries: &[&[u8]]) -> Result<PathBuf, String> {
    let home = environment_path(environment_value(entries, b"HOME="))
        .ok_or("Cannot locate the running CLI home directory.")?;
    let (directory, filename) = match cli {
        TitleCli::Codex => (
            environment_path(environment_value(entries, b"CODEX_HOME="))
                .unwrap_or_else(|| home.join(".codex")),
            "config.toml",
        ),
        TitleCli::Agy => (home.join(".gemini/config"), "mcp_config.json"),
        TitleCli::Cursor => (home.join(".cursor"), "mcp.json"),
        TitleCli::Claude => {
            if environment_value(entries, b"CLAUDE_CONFIG_DIR=").is_some() {
                return Err("Cannot safely resolve Claude MCP configuration while CLAUDE_CONFIG_DIR is set.".into());
            }
            (home, ".claude.json")
        }
        _ => return crate::cli_mcp::configuration_path(cli, entries),
    };
    resolved_config_path(&directory, filename)
}

#[cfg(target_os = "linux")]
pub(crate) fn configuration(process: TitleProcess) -> Result<(PathBuf, bool), String> {
    if matches!(process.cli, TitleCli::Gemini | TitleCli::Qwen) {
        let mut args = Vec::new();
        fs::File::open(format!("/proc/{}/cmdline", process.pid))
            .and_then(|file| file.take(LIMIT + 1).read_to_end(&mut args))
            .map_err(|_| "Cannot read CLI configuration arguments.")?;
        if args.len() as u64 > LIMIT {
            return Err("CLI arguments exceed 1 MiB.".into());
        }
        let executable = fs::read_link(format!("/proc/{}/exe", process.pid))
            .map_err(|_| "Cannot read the running CLI executable.")?;
        check_configuration_arguments(
            process.cli,
            &executable,
            &args.split(|byte| *byte == 0).collect::<Vec<_>>(),
        )?;
    }
    let bytes = process_environment(process.pid)?;
    let entries = bytes.split(|byte| *byte == 0).collect::<Vec<_>>();
    title_configuration_from_environment(process.cli, &entries)
}

#[cfg(target_os = "macos")]
pub(crate) fn configuration(process: TitleProcess) -> Result<(PathBuf, bool), String> {
    let bytes = macos_process::process_args(process.pid)
        .ok_or("Cannot read the running CLI configuration location.")?;
    let parsed =
        parse_process_args(&bytes).ok_or("Cannot parse the running CLI configuration location.")?;
    let executable = macos_process::process_path(process.pid)
        .ok_or("Cannot read the running CLI executable.")?;
    check_configuration_arguments(process.cli, &executable, &parsed.argv)?;
    title_configuration_from_environment(process.cli, &parsed.environment)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn check_configuration_arguments(
    cli: TitleCli,
    executable: &Path,
    argv: &[&[u8]],
) -> Result<(), String> {
    if matches!(
        cli,
        TitleCli::Codex | TitleCli::Claude | TitleCli::Cursor | TitleCli::Agy
    ) {
        return Ok(());
    }
    let arguments = cli_arguments(cli, executable, argv)?;
    for arg in arguments.iter().take_while(|arg| **arg != b"--") {
        let flag = arg.split(|byte| *byte == b'=').next().unwrap_or_default();
        if matches!(
            flag,
            b"--config"
                | b"--config-file"
                | b"--config-location"
                | b"--settings-file"
                | b"--data-dir"
                | b"--mcp-config"
                | b"--additional-mcp-config"
                | b"--profile"
                | b"--dev"
        ) {
            return Err("This CLI was started with a configuration override. Register Lomi in that configuration, or use Settings for the default user configuration.".into());
        }
    }
    Ok(())
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn check_mcp_configuration_arguments(
    cli: TitleCli,
    executable: &Path,
    argv: &[&[u8]],
) -> Result<(), String> {
    let arguments = cli_arguments(cli, executable, argv)?;
    for arg in arguments.iter().take_while(|arg| **arg != b"--") {
        let flag = arg.split(|byte| *byte == b'=').next().unwrap_or_default();
        if matches!(
            flag,
            b"--mcp-config" | b"--strict-mcp-config" | b"--additional-mcp-config"
        ) {
            return Err("This CLI was started with a custom MCP configuration. Register Lomi there or use Settings for its default user configuration.".into());
        }
    }
    check_configuration_arguments(cli, executable, argv)
}

#[cfg(target_os = "linux")]
pub(crate) fn mcp_configuration(process: TitleProcess) -> Result<PathBuf, String> {
    let mut args = Vec::new();
    fs::File::open(format!("/proc/{}/cmdline", process.pid))
        .and_then(|file| file.take(LIMIT + 1).read_to_end(&mut args))
        .map_err(|_| "Cannot read the running CLI configuration arguments.")?;
    if args.len() as u64 > LIMIT {
        return Err("CLI arguments exceed 1 MiB.".into());
    }
    let executable = fs::read_link(format!("/proc/{}/exe", process.pid))
        .map_err(|_| "Cannot read the running CLI executable.")?;
    check_mcp_configuration_arguments(
        process.cli,
        &executable,
        &args.split(|byte| *byte == 0).collect::<Vec<_>>(),
    )?;
    let bytes = process_environment(process.pid)?;
    let entries = bytes.split(|byte| *byte == 0).collect::<Vec<_>>();
    mcp_configuration_from_environment(process.cli, &entries)
}

#[cfg(target_os = "macos")]
pub(crate) fn mcp_configuration(process: TitleProcess) -> Result<PathBuf, String> {
    let bytes = macos_process::process_args(process.pid)
        .ok_or("Cannot read the running CLI configuration location.")?;
    let parsed =
        parse_process_args(&bytes).ok_or("Cannot parse the running CLI configuration location.")?;
    let executable = macos_process::process_path(process.pid)
        .ok_or("Cannot read the running CLI executable.")?;
    check_mcp_configuration_arguments(process.cli, &executable, &parsed.argv)?;
    mcp_configuration_from_environment(process.cli, &parsed.environment)
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub(crate) fn configuration(_process: TitleProcess) -> Result<(PathBuf, bool), String> {
    Err("Automatic CLI title setup is currently available on Linux and macOS.".into())
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub(crate) fn mcp_configuration(_process: TitleProcess) -> Result<PathBuf, String> {
    Err("Automatic MCP configuration setup is currently available on Linux and macOS.".into())
}

fn truthy(value: &str) -> bool {
    matches!(
        value.to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

fn document(source: Option<&str>) -> Result<DocumentMut, String> {
    let doc = source
        .unwrap_or_default()
        .parse::<DocumentMut>()
        .map_err(|_| "CLI configuration is not valid TOML. The file was left intact.")?;
    if let Some(tui) = doc.get("tui") {
        let table = tui
            .as_table_like()
            .ok_or("Codex tui settings must be a TOML table.")?;
        if let Some(titles) = table.get("terminal_title") {
            if !titles
                .as_array()
                .is_some_and(|items| items.iter().all(|item| item.is_str()))
            {
                return Err(
                    "Codex terminal_title must be an array of strings. The file was left intact."
                        .into(),
                );
            }
        }
    }
    Ok(doc)
}

fn agy_command() -> Result<String, String> {
    let executable = std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .unwrap_or(std::env::current_exe().map_err(|error| error.to_string())?)
        .canonicalize()
        .map_err(|_| "Cannot locate Lomi's title formatter. Restart Lomi and try again.")?;
    let path = executable
        .to_str()
        .ok_or("The Lomi executable path is not UTF-8.")?;
    Ok(format!(
        "{} --agy-terminal-title",
        crate::shell::quote(path, "bash")?
    ))
}

/// Resolves the active conversation's title without opening a window or reading transcripts.
pub fn print_agy_title() -> Result<(), String> {
    let mut input = String::new();
    std::io::stdin()
        .take(LIMIT + 1)
        .read_to_string(&mut input)
        .map_err(|_| "Cannot read agy title data.")?;
    if input.len() as u64 > LIMIT {
        return Err("agy title data exceeds 1 MiB.".into());
    }
    let data: Value = serde_json::from_str(&input).map_err(|_| "Invalid agy title data.")?;
    if !data.is_object() {
        return Err("agy title data must be a JSON object.".into());
    }
    let annotations = crate::shell::home().join(".gemini/antigravity-cli/annotations");
    println!("{}", agy_title(&data, &annotations));
    Ok(())
}

fn agy_annotation_title(source: &str) -> Option<String> {
    // agy writes title as the first protobuf text field; never match text inside tags.
    let field = regex::Regex::new(r#"^\s*title\s*:\s*("(?:\\.|[^"\\])*")"#).ok()?;
    let quoted = field.captures(source)?.get(1)?.as_str();
    let escapes = regex::Regex::new(r#"\\\\|\\x([0-9a-fA-F]{2})|\\U([0-9a-fA-F]{8})"#).ok()?;
    let quoted = escapes.replace_all(quoted, |captures: &regex::Captures<'_>| {
        if let Some(hex) = captures.get(1) {
            format!("\\u00{}", hex.as_str())
        } else if let Some(hex) = captures.get(2) {
            u32::from_str_radix(hex.as_str(), 16)
                .ok()
                .and_then(char::from_u32)
                .and_then(|character| serde_json::to_string(&character.to_string()).ok())
                .map(|quoted| quoted[1..quoted.len() - 1].to_owned())
                .unwrap_or_else(|| captures[0].to_owned())
        } else {
            captures[0].to_owned()
        }
    });
    serde_json::from_str::<String>(&quoted)
        .ok()
        .filter(|title| !title.trim().is_empty())
}

fn agy_title(data: &Value, annotations: &Path) -> String {
    let id = data["conversation_id"]
        .as_str()
        .filter(|id| !id.is_empty())
        .or_else(|| data["session_id"].as_str())
        .filter(|id| !id.is_empty());
    let title = id
        .and_then(|id| {
            if id.len() > 128
                || !id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            {
                return None;
            }
            let path = annotations.join(format!("{id}.pbtxt"));
            if !path.symlink_metadata().ok()?.is_file() {
                return None;
            }
            // The summaries database may lag behind active conversations and /resume renames.
            agy_annotation_title(&read(&path).ok()??)
        })
        .or_else(|| {
            data["conversation_title"]
                .as_str()
                .filter(|title| !title.trim().is_empty())
                .map(str::to_owned)
        });
    title
        .as_deref()
        .unwrap_or("agy")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|character| !character.is_control())
        .take(256)
        .collect()
}

fn json_document(cli: TitleCli, source: Option<&str>) -> Result<Value, String> {
    let doc: Value = if matches!(cli, TitleCli::Gemini | TitleCli::Qwen) {
        crate::cli_mcp::json_document(cli, source)?
    } else {
        serde_json::from_str(source.unwrap_or("{}"))
            .map_err(|_| "CLI configuration is not valid JSON. The file was left intact.")?
    };
    if !doc.is_object() {
        return Err("CLI configuration must be a JSON object.".into());
    }
    let (section, key) = match cli {
        TitleCli::Agy => ("title", "enabled"),
        TitleCli::Cursor => ("display", "showStatusIndicators"),
        TitleCli::Claude => ("env", "CLAUDE_CODE_DISABLE_TERMINAL_TITLE"),
        TitleCli::Gemini | TitleCli::Qwen => ("ui", "hideWindowTitle"),
        _ => return Err("Automatic title configuration is not available for this CLI.".into()),
    };
    if let Some(settings) = doc.get(section) {
        if !settings.is_object() {
            return Err(format!("CLI {section} settings must be a JSON object."));
        }
        if let Some(value) = settings.get(key) {
            if !(if cli == TitleCli::Claude {
                value.is_string()
            } else {
                value.is_boolean()
            }) {
                return Err(format!(
                    "CLI {section}.{key} has an invalid type. The file was left intact."
                ));
            }
        }
    }
    if matches!(cli, TitleCli::Gemini | TitleCli::Qwen) {
        for key in ["dynamicWindowTitle", "showStatusInTitle"] {
            if doc
                .get("ui")
                .and_then(|ui| ui.get(key))
                .is_some_and(|value| !value.is_boolean())
            {
                return Err(format!(
                    "CLI ui.{key} must be a boolean. The file was left intact."
                ));
            }
        }
    }
    if cli == TitleCli::Agy {
        for key in ["type", "command"] {
            if doc
                .get("title")
                .and_then(|title| title.get(key))
                .is_some_and(|value| !value.is_string())
            {
                return Err(format!("agy title.{key} must be a string."));
            }
        }
    }
    if cli == TitleCli::Claude
        && doc
            .get("terminalTitleFromRename")
            .is_some_and(|value| !value.is_boolean())
    {
        return Err("Claude Code terminalTitleFromRename must be a boolean.".into());
    }
    Ok(doc)
}

pub(crate) fn configured(
    cli: TitleCli,
    source: Option<&str>,
    disabled: bool,
) -> Result<bool, String> {
    if cli == TitleCli::Codex {
        let doc = document(source)?;
        return Ok(doc
            .get("tui")
            .and_then(|tui| tui.get("terminal_title"))
            .and_then(Item::as_array)
            .is_some_and(|items| {
                items
                    .iter()
                    .any(|item| item.as_str() == Some("thread-title"))
            }));
    }
    let doc = json_document(cli, source)?;
    Ok(match cli {
        TitleCli::Agy => {
            doc["title"]["command"]
                .as_str()
                .is_some_and(|command| !command.trim().is_empty())
                && doc["title"]["enabled"].as_bool() != Some(false)
        }
        TitleCli::Cursor => doc["display"]["showStatusIndicators"] == true,
        TitleCli::Gemini => {
            doc["ui"]["hideWindowTitle"] != true && doc["ui"]["dynamicWindowTitle"] != false
        }
        TitleCli::Qwen => {
            doc["ui"]["hideWindowTitle"] != true && doc["ui"]["showStatusInTitle"] != false
        }
        TitleCli::Claude => {
            !doc["env"]["CLAUDE_CODE_DISABLE_TERMINAL_TITLE"]
                .as_str()
                .map(truthy)
                .unwrap_or(disabled)
                && doc["terminalTitleFromRename"].as_bool() != Some(false)
        }
        _ => return Err("Automatic title configuration is not available for this CLI.".into()),
    })
}

fn inspect(cli: TitleCli, path: &Path, disabled: bool) -> Result<Option<TitleSetup>, String> {
    let source = read(path)?;
    Ok(
        (!configured(cli, source.as_deref(), disabled)?).then(|| TitleSetup {
            cli,
            path: path.to_string_lossy().into_owned(),
            revision: revision(source.as_deref()),
        }),
    )
}

pub(crate) fn enable(cli: TitleCli, path: &Path, expected: Option<&str>) -> Result<(), String> {
    let source = read(path)?;
    let conflict =
        "CLI configuration changed. Check the settings again before allowing the update.";
    if revision(source.as_deref()).as_deref() != expected {
        return Err(conflict.into());
    }
    let output = if cli == TitleCli::Codex {
        let mut doc = document(source.as_deref())?;
        let tui = doc
            .entry("tui")
            .or_insert(Item::Table(Table::new()))
            .as_table_like_mut()
            .ok_or("Codex tui settings must be a TOML table.")?;
        let titles = tui.entry("terminal_title").or_insert(Item::None);
        let mut value =
            toml_edit::Value::Array(["activity", "thread-title"].into_iter().collect::<Array>());
        if let Some(previous) = titles.as_value() {
            *value.decor_mut() = previous.decor().clone();
        }
        *titles = Item::Value(value);
        doc.to_string()
    } else if matches!(cli, TitleCli::Gemini | TitleCli::Qwen) {
        json_document(cli, source.as_deref())?;
        let output = crate::cli_mcp::set_json(
            cli,
            source.as_deref().unwrap_or("{}\n"),
            &["ui", "hideWindowTitle"],
            &json!(false),
        )?;
        let key = if cli == TitleCli::Gemini {
            "dynamicWindowTitle"
        } else {
            "showStatusInTitle"
        };
        crate::cli_mcp::set_json(cli, &output, &["ui", key], &json!(true))?
    } else {
        let mut doc = json_document(cli, source.as_deref())?;
        match cli {
            TitleCli::Agy => {
                if doc["title"]["command"]
                    .as_str()
                    .is_none_or(|command| command.trim().is_empty())
                {
                    doc["title"]["type"] = json!("command");
                    doc["title"]["command"] = json!(agy_command()?);
                }
                doc["title"]["enabled"] = json!(true);
            }
            TitleCli::Cursor => {
                doc["display"]["showStatusIndicators"] = json!(true);
            }
            TitleCli::Claude => {
                doc["env"]["CLAUDE_CODE_DISABLE_TERMINAL_TITLE"] = json!("0");
                if doc["terminalTitleFromRename"] == false {
                    doc["terminalTitleFromRename"] = json!(true);
                }
            }
            _ => return Err("Automatic title configuration is not available for this CLI.".into()),
        }
        format!(
            "{}\n",
            serde_json::to_string_pretty(&doc).map_err(|error| error.to_string())?
        )
    };
    crate::cli_config::write(path, source.as_deref(), output)
}

#[tauri::command]
pub async fn inspect_cli_titles(
    window: Window,
    terminals: State<'_, Terminals>,
    state: State<'_, CliTitleConfig>,
    id: String,
    process: TitleProcess,
) -> Result<Option<TitleSetup>, String> {
    main_window(&window)?;
    let _guard = state.0.lock().map_err(|error| error.to_string())?;
    terminals.check_title_process(&id, process)?;
    let (path, disabled) = configuration(process)?;
    inspect(process.cli, &path, disabled)
}

#[tauri::command]
pub async fn enable_cli_titles(
    window: Window,
    terminals: State<'_, Terminals>,
    state: State<'_, CliTitleConfig>,
    id: String,
    process: TitleProcess,
    path: String,
    revision: Option<String>,
) -> Result<(), String> {
    main_window(&window)?;
    let _guard = state.0.lock().map_err(|error| error.to_string())?;
    terminals.check_title_process(&id, process)?;
    let (current, _) = configuration(process)?;
    if current != Path::new(&path) {
        return Err(
            "The running CLI configuration location changed. Check the settings again.".into(),
        );
    }
    enable(process.cli, &current, revision.as_deref())
}
