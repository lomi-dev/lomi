// These identifiers are recognized only while migrating persisted records.
// They are deliberately absent from TitleCli and every operational catalog.
pub(crate) fn is_retired_id(id: &str) -> bool {
    matches!(
        id,
        "aider"
            | "cline"
            | "goose"
            | "droid"
            | "openhands"
            | "continue"
            | "amp"
            | "auggie"
            | "crush"
            | "interpreter"
            | "junie"
            | "freebuff"
            | "sweagent"
            | "deepagents"
            | "trae"
    )
}

pub use lomi_cli_usage::catalog::TitleCli;
