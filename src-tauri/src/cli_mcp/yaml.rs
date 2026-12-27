use super::{entry_shape, keys, owned, Registration};
use crate::cli_titles::TitleCli;
use lomi_cli_usage::catalog::McpEntry;
use serde_json::{json, Value};

fn document(source: Option<&str>) -> Result<Value, String> {
    let options = serde_saphyr::options! {
        duplicate_keys: serde_saphyr::DuplicateKeyPolicy::Error,
        merge_keys: serde_saphyr::MergeKeyPolicy::Error,
        reject_unsupported_tags: true,
        strict_booleans: true,
        with_snippet: false,
        budget: serde_saphyr::budget! {
            max_depth: 64,
            max_nodes: 50_000,
            max_events: 100_000,
            max_total_scalar_bytes: 1024 * 1024,
            max_aliases: 0,
            max_anchors: 0,
        },
    };
    let value: Value = serde_saphyr::from_str_with_options(source.unwrap_or("{}"), options)
        .map_err(|_| "CLI YAML is invalid or uses unsupported aliases, tags, or merge keys. The file was left intact.")?;
    if !value.is_object() {
        return Err("CLI YAML configuration must be a mapping.".into());
    }
    Ok(value)
}

/// The key of the program: Goose extensions call it `cmd`.
fn command_key(cli: TitleCli) -> &'static str {
    match entry_shape(cli) {
        McpEntry::Extension => "cmd",
        _ => "command",
    }
}

fn entry(cli: TitleCli, doc: &Value) -> Result<Option<&Value>, String> {
    let Some(servers) = doc.get(keys(cli)[0]) else {
        return Ok(None);
    };
    Ok(servers
        .as_object()
        .ok_or("CLI MCP settings must be a mapping.")?
        .get("lomi"))
}

pub(super) fn configured(
    cli: TitleCli,
    source: Option<&str>,
    expected: Option<&Registration>,
) -> Result<bool, String> {
    let doc = document(source)?;
    let Some(entry) = entry(cli, &doc)? else {
        return Ok(false);
    };
    if !entry.is_object() {
        return Err("Lomi MCP settings must be a mapping.".into());
    }
    let Some(expected) = expected else {
        return Ok(false);
    };
    Ok(entry[command_key(cli)] == expected.command
        && entry["args"] == json!(expected.args)
        && entry.get("url").is_none()
        && entry.get("uri").is_none()
        && entry["disabled"] != true
        && entry["enabled"] != false
        // Goose starts an extension only with all of these.
        && (entry_shape(cli) != McpEntry::Extension
            || (entry["enabled"] == true && entry["type"] == "stdio" && entry["name"] == "lomi")))
}

pub(super) fn updated(
    cli: TitleCli,
    source: Option<&str>,
    expected: &Registration,
) -> Result<String, String> {
    let mut doc = document(source)?;
    let existing = entry(cli, &doc)?;
    if existing.is_some_and(|entry| {
        !owned(
            entry.get(command_key(cli)).and_then(Value::as_str),
            entry
                .get("args")
                .and_then(Value::as_array)
                .and_then(|args| args.iter().map(Value::as_str).collect()),
            expected,
        )
    }) {
        return Err("A different MCP server is already named lomi. Rename that entry before installing Lomi MCP.".into());
    }
    let mut value = existing.cloned().unwrap_or_else(|| json!({}));
    let server = value
        .as_object_mut()
        .ok_or("Lomi MCP settings must be a mapping.")?;
    server.insert(command_key(cli).into(), json!(expected.command));
    server.insert("args".into(), json!(expected.args));
    server.remove("url");
    server.remove("uri");
    if entry_shape(cli) == McpEntry::Extension {
        server.insert("name".into(), json!("lomi"));
        server.insert("type".into(), json!("stdio"));
        server.insert("enabled".into(), json!(true));
    }
    if server.contains_key("disabled") {
        server.insert("disabled".into(), json!(false));
    }
    if server.contains_key("enabled") {
        server.insert("enabled".into(), json!(true));
    }
    doc.as_object_mut()
        .unwrap()
        .entry(keys(cli)[0])
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("CLI MCP settings must be a mapping.")?
        .insert("lomi".into(), value);
    serde_saphyr::to_string(&doc).map_err(|_| "Cannot serialize CLI YAML configuration.".into())
}
