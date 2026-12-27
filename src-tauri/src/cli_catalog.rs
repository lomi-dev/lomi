// These identifiers are recognized only while migrating persisted records.
// They are deliberately absent from TitleCli and every operational catalog.
pub(crate) fn is_retired_id(id: &str) -> bool {
    matches!(
        id,
        "droid"
            | "amp"
            | "auggie"
            | "interpreter"
            | "junie"
            | "freebuff"
            | "sweagent"
            | "deepagents"
            | "trae"
            | "cursor"
    )
}

pub use lomi_cli_usage::catalog::{TitleCli, CATALOG};

#[cfg(test)]
mod tests {
    use super::*;

    /// The interface keeps the names it draws in TypeScript; this holds the two lists equal.
    #[test]
    fn the_interface_names_every_cli_as_the_catalog_does() {
        let source = include_str!("../../src/cli-agents.ts");
        let list = source
            .split_once("export const cliNames = {")
            .and_then(|(_, rest)| rest.split_once("} as const;"))
            .unwrap()
            .0;
        let shown: std::collections::BTreeSet<_> = list
            .lines()
            .filter_map(|line| line.trim().trim_end_matches(',').split_once(": "))
            .map(|(id, name)| (id, name.trim_matches('"')))
            .collect();
        let known = CATALOG.iter().map(|entry| (entry.id, entry.name)).collect();
        assert_eq!(shown, known);
        for entry in &CATALOG {
            assert!(
                !is_retired_id(entry.id),
                "{} would lose its inbox",
                entry.id
            );
        }
    }

    /// `docs/cli-compatibility.md` is written from the catalog:
    /// `UPDATE_DOCS=1 cargo test --lib cli_catalog` rewrites its table.
    #[test]
    fn the_compatibility_table_matches_the_catalog() {
        use lomi_cli_usage::catalog::{Access, Chat, Mcp, Releases, Signals};
        let mut table = vec![[
            "CLI", "Command", "State", "Lomi MCP", "Chat", "Titles", "Quota", "Updates",
        ]
        .map(String::from)];
        let yes = |on: bool| if on { "yes" } else { "–" }.to_owned();
        for entry in &CATALOG {
            let signals = match entry.signals {
                Signals::Status => "OSC 7501",
                Signals::Title => "title",
                Signals::Progress => "working only",
                Signals::None => "–",
            };
            let chat = match entry.chat {
                Chat::None(_) => "–".into(),
                Chat::Claude | Chat::Codex => "read-only, edit, full".into(),
                Chat::Acp(acp) => [
                    (acp.read_only != Access::Unlimited).then_some("read-only"),
                    (acp.edit != Access::Unlimited).then_some("edit"),
                    Some("full"),
                ]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(", "),
            };
            let updates = match entry.releases {
                Some(Releases::Npm(_)) => "npm",
                Some(Releases::Pypi(_)) => "PyPI",
                Some(Releases::Github(_)) => "GitHub",
                Some(Releases::Feed(_)) => "vendor",
                None => "–",
            };
            table.push([
                entry.name.into(),
                format!("`{}`", entry.commands[0]),
                signals.into(),
                match entry.mcp {
                    Mcp::File { .. } => "one click".into(),
                    Mcp::Manual(_) => "–".into(),
                },
                chat,
                yes(entry.titles),
                yes(entry.usage),
                updates.into(),
            ]);
        }
        table[1..].sort_by_key(|row| row[0].to_lowercase());
        let width = |column: usize| {
            table
                .iter()
                .map(|row| row[column].chars().count())
                .max()
                .unwrap()
        };
        let line = |cells: Vec<String>| format!("| {} |\n", cells.join(" | "));
        let mut lines: Vec<String> = table
            .iter()
            .map(|row| {
                line(
                    row.iter()
                        .enumerate()
                        .map(|(column, cell)| format!("{cell:<width$}", width = width(column)))
                        .collect(),
                )
            })
            .collect();
        lines.insert(
            1,
            line((0..8).map(|column| "-".repeat(width(column))).collect()),
        );
        let table = lines.concat();

        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../docs/cli-compatibility.md");
        let doc = std::fs::read_to_string(path).unwrap();
        let (before, rest) = doc.split_once("<!-- catalog -->\n\n").unwrap();
        let (shown, after) = rest.split_once("\n<!-- /catalog -->").unwrap();
        if std::env::var_os("UPDATE_DOCS").is_some() {
            std::fs::write(
                path,
                format!("{before}<!-- catalog -->\n\n{table}\n<!-- /catalog -->{after}"),
            )
            .unwrap();
        } else {
            assert_eq!(
                shown, table,
                "run UPDATE_DOCS=1 cargo test --lib cli_catalog"
            );
        }
    }
}
