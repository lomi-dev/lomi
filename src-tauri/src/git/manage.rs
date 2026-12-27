use super::{history, local};
use serde::{Deserialize, Serialize};
use std::path::Path;

const REF_LIMIT: usize = 1000;
const STASH_LIMIT: usize = 100;
const OUTPUT_LIMIT: usize = 8 * 1024 * 1024;
const CONFLICTS: &str =
    "Conflicts need to be resolved. Open the conflicted files, resolve them, then continue.";
const STALE_STASH: &str = "The stash list changed. Refresh and try again.";

#[derive(Debug, Default, PartialEq)]
pub(super) struct Tracking {
    pub(super) upstream: Option<String>,
    pub(super) ahead: u32,
    pub(super) behind: u32,
}

/// Parses `[ahead 1, behind 2]` or `[gone]` as printed under `LC_ALL=C`.
fn parse_track(track: &str) -> (bool, u32, u32) {
    let (mut gone, mut ahead, mut behind) = (false, 0, 0);
    for part in track.trim_matches(['[', ']']).split(", ") {
        if part == "gone" {
            gone = true;
        } else if let Some(count) = part.strip_prefix("ahead ") {
            ahead = count.parse().unwrap_or(0);
        } else if let Some(count) = part.strip_prefix("behind ") {
            behind = count.parse().unwrap_or(0);
        }
    }
    (gone, ahead, behind)
}

/// Reads the leading `## ` entry of `git status --porcelain=v1 -z --branch`.
pub(super) fn parse_branch_header(status: &[u8]) -> Tracking {
    let Some(header) = status
        .split(|byte| *byte == 0)
        .next()
        .and_then(|entry| entry.strip_prefix(b"## "))
    else {
        return Tracking::default();
    };
    let header = String::from_utf8_lossy(header);
    let header = header.strip_prefix("No commits yet on ").unwrap_or(&header);
    // Reference names cannot contain ".." or spaces.
    let Some((_, upstream)) = header.split_once("...") else {
        return Tracking::default();
    };
    let (upstream, track) = upstream.split_once(' ').unwrap_or((upstream, ""));
    let (gone, ahead, behind) = parse_track(track);
    Tracking {
        upstream: (!gone).then(|| upstream.to_owned()),
        ahead,
        behind,
    }
}

pub(super) fn operation(git_dir: &Path) -> Option<&'static str> {
    [
        ("rebase-merge", "rebase"),
        ("rebase-apply", "rebase"),
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
    ]
    .into_iter()
    .find(|(entry, _)| git_dir.join(entry).exists())
    .map(|(_, operation)| operation)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    head: Option<String>,
    head_message: Option<String>,
    head_parents: Vec<String>,
    branches: Vec<Branch>,
    remote_branches: Vec<Branch>,
    tags: Vec<Tag>,
    stashes: Vec<Stash>,
    remotes: Vec<Remote>,
    limited: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Branch {
    name: String,
    id: String,
    subject: String,
    committed_at: String,
    upstream: Option<String>,
    gone: bool,
    ahead: u32,
    behind: u32,
    current: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Tag {
    name: String,
    id: String,
    subject: String,
    committed_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Stash {
    index: u32,
    id: String,
    message: String,
    created_at: String,
}

#[derive(Serialize)]
struct Remote {
    name: String,
    url: String,
}

fn read(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let bytes = history::bounded_bytes(root, args, OUTPUT_LIMIT)?;
    if bytes.len() > OUTPUT_LIMIT {
        return Err("The Git repository details exceed the supported limit.".into());
    }
    Ok(bytes)
}

/// Resolves a validated reference or object id to a commit id, if it exists.
fn find_commit(root: &Path, revision: &str) -> Result<Option<String>, String> {
    let revision = format!("{revision}^{{commit}}");
    let output = super::command(
        root,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            "--end-of-options",
            &revision,
        ],
    )?;
    Ok(output.status.success().then(|| {
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .last()
            .unwrap_or_default()
            .to_owned()
    }))
}

fn references(
    root: &Path,
    namespace: &str,
    sort: &str,
    format: &str,
    limited: &mut bool,
) -> Result<Vec<Vec<String>>, String> {
    let count = format!("--count={}", REF_LIMIT + 1);
    let bytes = read(
        root,
        &["for-each-ref", &count, sort, format, "--", namespace],
    )?;
    let mut records: Vec<Vec<String>> = bytes
        .split(|byte| *byte == b'\n')
        .filter(|record| !record.is_empty())
        .map(|record| {
            record
                .split(|byte| *byte == 0)
                .map(|field| String::from_utf8_lossy(field).into_owned())
                .collect()
        })
        .collect();
    *limited |= records.len() > REF_LIMIT;
    records.truncate(REF_LIMIT);
    Ok(records)
}

fn branches(root: &Path, namespace: &str, limited: &mut bool) -> Result<Vec<Branch>, String> {
    let format = "--format=%(refname:lstrip=2)%00%(objectname)%00%(subject)%00%(committerdate:iso-strict)%00%(upstream:short)%00%(upstream:track)%00%(HEAD)%00%(symref)";
    references(root, namespace, "--sort=-committerdate", format, limited)?
        .into_iter()
        .filter(|fields| fields.get(7).is_some_and(String::is_empty))
        .map(|fields| {
            let [name, id, subject, committed_at, upstream, track, head, _] =
                <[String; 8]>::try_from(fields).map_err(|_| "Cannot read the Git branches.")?;
            let (gone, ahead, behind) = parse_track(&track);
            Ok(Branch {
                name,
                id,
                subject,
                committed_at,
                upstream: (!upstream.is_empty()).then_some(upstream),
                gone,
                ahead,
                behind,
                current: head == "*",
            })
        })
        .collect()
}

fn tags(root: &Path, limited: &mut bool) -> Result<Vec<Tag>, String> {
    let format = "--format=%(refname:lstrip=2)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(subject)%00%(creatordate:iso-strict)";
    Ok(
        references(root, "refs/tags", "--sort=-creatordate", format, limited)?
            .into_iter()
            .filter_map(|fields| {
                let [name, id, kind, peeled, peeled_kind, subject, committed_at] =
                    <[String; 7]>::try_from(fields).ok()?;
                let id = if kind == "commit" {
                    id
                } else if peeled_kind == "commit" {
                    peeled
                } else {
                    return None;
                };
                Some(Tag {
                    name,
                    id,
                    subject,
                    committed_at,
                })
            })
            .collect(),
    )
}

fn stashes(root: &Path) -> Result<Vec<Stash>, String> {
    if find_commit(root, "refs/stash")?.is_none() {
        return Ok(Vec::new());
    }
    let count = format!("--max-count={STASH_LIMIT}");
    let bytes = read(
        root,
        &[
            "log",
            "-g",
            "-z",
            "--no-show-signature",
            "--encoding=UTF-8",
            "--format=%H%x00%gs%x00%cI",
            &count,
            "refs/stash",
            "--",
        ],
    )?;
    let fields: Vec<_> = bytes
        .split(|byte| *byte == 0)
        .map(|field| String::from_utf8_lossy(field).into_owned())
        .collect();
    Ok(fields
        .chunks(3)
        .filter(|fields| fields.len() == 3)
        .zip(0..)
        .map(|(fields, index)| Stash {
            index,
            id: fields[0].clone(),
            message: fields[1].clone(),
            created_at: fields[2].clone(),
        })
        .collect())
}

/// Credentials never reach the UI. HTTP user names are often tokens themselves.
fn redact_url(url: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://") else {
        return url.to_owned();
    };
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, path) = rest.split_at(end);
    let Some((user, host)) = authority.rsplit_once('@') else {
        return url.to_owned();
    };
    if scheme.to_ascii_lowercase().starts_with("http") {
        format!("{scheme}://{host}{path}")
    } else {
        let user = user.split(':').next().unwrap_or_default();
        format!("{scheme}://{user}@{host}{path}")
    }
}

fn remote_list(root: &Path) -> Result<Vec<Remote>, String> {
    let output = super::command(
        root,
        &["config", "--null", "--get-regexp", r"^remote\..*\.url$"],
    )?;
    if output.status.code() == Some(1) {
        return Ok(Vec::new());
    }
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    let mut remotes: Vec<Remote> = Vec::new();
    for entry in output.stdout.split(|byte| *byte == 0) {
        let entry = String::from_utf8_lossy(entry);
        let Some((key, url)) = entry.split_once('\n') else {
            continue;
        };
        let Some(name) = key
            .strip_prefix("remote.")
            .and_then(|key| key.strip_suffix(".url"))
        else {
            continue;
        };
        if !remotes.iter().any(|remote| remote.name == name) {
            remotes.push(Remote {
                name: name.to_owned(),
                url: redact_url(url),
            });
        }
    }
    Ok(remotes)
}

pub(super) fn overview(root: &Path) -> Result<Overview, String> {
    let head = find_commit(root, "HEAD")?;
    let mut head_message = None;
    let mut head_parents = Vec::new();
    if let Some(head) = &head {
        let commit = read(root, &["cat-file", "commit", head])?;
        let commit = String::from_utf8_lossy(&commit);
        let (headers, message) = commit.split_once("\n\n").unwrap_or((&commit, ""));
        head_parents = headers
            .lines()
            .filter_map(|line| line.strip_prefix("parent "))
            .map(str::to_owned)
            .collect();
        head_message = Some(message.trim_end_matches('\n').to_owned());
    }
    let mut limited = false;
    Ok(Overview {
        head,
        head_message,
        head_parents,
        branches: branches(root, "refs/heads", &mut limited)?,
        remote_branches: branches(root, "refs/remotes", &mut limited)?,
        tags: tags(root, &mut limited)?,
        stashes: stashes(root)?,
        remotes: remote_list(root)?,
        limited,
    })
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    Ours,
    Theirs,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ResetMode {
    Soft,
    Mixed,
    Hard,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Action {
    SwitchBranch {
        name: String,
    },
    TrackBranch {
        remote: String,
        name: String,
    },
    CreateBranch {
        name: String,
        from: Option<String>,
        switch: bool,
    },
    RenameBranch {
        from: String,
        to: String,
    },
    DeleteBranch {
        name: String,
        force: bool,
    },
    DeleteRemoteBranch {
        remote: String,
        name: String,
    },
    PublishBranch {
        remote: String,
    },
    Merge {
        reference: String,
    },
    Rebase {
        reference: String,
    },
    ContinueOperation,
    AbortOperation,
    SkipOperation,
    ResolveConflict {
        path: String,
        side: Side,
    },
    AmendCommit {
        id: String,
        message: String,
    },
    UndoCommit {
        id: String,
    },
    Reset {
        branch: String,
        id: String,
        mode: ResetMode,
    },
    RevertCommit {
        id: String,
    },
    CherryPick {
        id: String,
    },
    CheckoutCommit {
        id: String,
    },
    StashSave {
        message: Option<String>,
        include_untracked: bool,
    },
    StashApply {
        index: u32,
        id: String,
    },
    StashPop {
        index: u32,
        id: String,
    },
    StashDrop {
        index: u32,
        id: String,
    },
    CreateTag {
        name: String,
        message: Option<String>,
        id: String,
    },
    DeleteTag {
        name: String,
    },
    PushTag {
        remote: String,
        name: String,
    },
    AddRemote {
        name: String,
        url: String,
    },
    SetRemoteUrl {
        name: String,
        url: String,
    },
    RemoveRemote {
        name: String,
    },
}

impl Action {
    /// False only for network actions that must not block saving files meanwhile.
    pub(crate) fn touches_worktree(&self) -> bool {
        !matches!(
            self,
            Self::PublishBranch { .. } | Self::DeleteRemoteBranch { .. } | Self::PushTag { .. }
        )
    }
}

// `:` is Git's no-op editor; the mutation environment has no GIT_EDITOR.
fn run(root: &Path, args: &[&str]) -> Result<(), String> {
    let mut full = vec!["-c", "core.editor=:"];
    full.extend_from_slice(args);
    super::checked_repository(root, &full).map(drop)
}

/// For commands that can stop on conflicts and report them only on stdout.
fn run_conflicting(root: &Path, args: &[&str]) -> Result<(), String> {
    run(root, args).map_err(
        |error| match super::checked(root, &["ls-files", "-u", "-z"]) {
            Ok(unmerged) if !unmerged.is_empty() => CONFLICTS.into(),
            _ => error,
        },
    )
}

/// Returns `<namespace><name>` for a name Git cannot read as an option or revision.
fn full_name(namespace: &str, name: &str) -> Result<String, String> {
    if name.starts_with('-')
        || name == "HEAD"
        || !local::valid_head_reference(&format!("refs/heads/{name}"))
    {
        return Err("This is not a valid Git name.".into());
    }
    Ok(format!("{namespace}{name}"))
}

fn existing(root: &Path, revision: &str) -> Result<String, String> {
    find_commit(root, revision)?
        .ok_or_else(|| "This Git reference no longer exists. Refresh and try again.".into())
}

fn commit_id(root: &Path, id: &str) -> Result<String, String> {
    local::validate_object_id(id).map_err(|_| "A full commit hash is required.")?;
    existing(root, id)
}

/// Accepts a full branch, remote branch or tag reference, or a full commit id.
fn revision(root: &Path, reference: &str) -> Result<String, String> {
    for namespace in ["refs/heads/", "refs/remotes/", "refs/tags/"] {
        if let Some(name) = reference.strip_prefix(namespace) {
            full_name(namespace, name)?;
            return existing(root, reference);
        }
    }
    commit_id(root, reference)
}

/// Git quotes the argument in the merge message, so prefer the short name when it
/// cannot resolve to anything else.
fn merge_name<'a>(root: &Path, reference: &'a str) -> Result<&'a str, String> {
    let Some(short) = ["refs/heads/", "refs/remotes/", "refs/tags/"]
        .iter()
        .find_map(|namespace| reference.strip_prefix(namespace))
    else {
        return Ok(reference);
    };
    let output = super::command(root, &["rev-parse", "--symbolic-full-name", short, "--"])?;
    let resolved = String::from_utf8_lossy(&output.stdout);
    Ok(if resolved.lines().next() == Some(reference) {
        short
    } else {
        reference
    })
}

fn configured_remote(root: &Path, remote: &str) -> Result<(), String> {
    full_name("refs/remotes/", remote)?;
    local::validate_remote(root, remote)
}

fn remote_url(url: &str) -> Result<(), String> {
    // `<helper>::<address>` runs an arbitrary remote helper.
    let helper = url.split_once("::").is_some_and(|(helper, _)| {
        !helper.is_empty()
            && helper
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"+-.".contains(&byte))
    });
    if url.is_empty()
        || url.len() > 2048
        || url.starts_with('-')
        || url.chars().any(char::is_control)
        || helper
    {
        return Err("This remote URL is not supported.".into());
    }
    Ok(())
}

/// Merges replace ignored files without asking, so every path that `to` brings
/// in and the index does not know must be free. `from` narrows it to changes.
fn reject_overwrites(root: &Path, from: Option<&str>, to: &str) -> Result<(), String> {
    let names = ["diff", "--no-renames", "--name-only", "-z"];
    let list = |args: &[&str]| read(root, &[&names[..], args].concat());
    let missing = list(&["--cached", "--diff-filter=D", to, "--"])?;
    let changed = match from {
        Some(from) => list(&["--diff-filter=d", from, to, "--"])?,
        None => missing.clone(),
    };
    let changed: std::collections::HashSet<_> = changed.split(|byte| *byte == 0).collect();
    for name in missing
        .split(|byte| *byte == 0)
        .filter(|name| !name.is_empty() && changed.contains(name))
    {
        let name = String::from_utf8_lossy(name);
        let path = Path::new(name.as_ref());
        for part in path.ancestors() {
            let Ok(metadata) = root.join(part).symlink_metadata() else {
                continue;
            };
            if part != path && metadata.is_dir() {
                break;
            }
            // Renames that only change case find the tracked file itself.
            let spec = format!(":(top,literal,icase){}", part.to_string_lossy());
            if read(root, &["ls-files", "-z", "--", &spec])?.is_empty() {
                return Err(format!(
                    "\u{201c}{}\u{201d} is not tracked by Git and the incoming version would replace it. Move or rename it, then try again.",
                    part.display()
                ));
            }
            break;
        }
    }
    Ok(())
}

fn expect_head(root: &Path, id: &str) -> Result<String, String> {
    let id = commit_id(root, id)?;
    if existing(root, "HEAD")? != id {
        return Err("The last commit changed. Refresh and try again.".into());
    }
    Ok(id)
}

fn has_parent(root: &Path, id: &str, number: u8) -> Result<bool, String> {
    Ok(find_commit(root, &format!("{id}^{number}"))?.is_some())
}

fn operation_in_progress(root: &Path) -> Result<&'static str, String> {
    let git_dir = super::checked(root, &["rev-parse", "--absolute-git-dir"])?;
    let git_dir = String::from_utf8_lossy(&git_dir);
    operation(Path::new(git_dir.trim_end_matches(['\r', '\n'])))
        .ok_or_else(|| "No Git operation is in progress. Refresh Source Control.".into())
}

fn resolve_conflict(root: &Path, path: &str, side: Side) -> Result<(), String> {
    super::relative(path)?;
    if local::private_staging_path(Path::new(path)) {
        return Err("This path is reserved for private file recovery.".into());
    }
    let unmerged = super::checked(
        root,
        &["--literal-pathspecs", "ls-files", "-u", "-z", "--", path],
    )?;
    // `<mode> <id> <stage>\t<path>`; a directory pathspec also lists its children.
    let stages: Vec<u8> = unmerged
        .split(|byte| *byte == 0)
        .filter_map(|entry| {
            let tab = entry.iter().position(|byte| *byte == b'\t')?;
            (&entry[tab + 1..] == path.as_bytes()).then(|| entry[tab - 1])
        })
        .collect();
    if stages.is_empty() {
        return Err("This file has no conflict to resolve. Refresh and try again.".into());
    }
    let (stage, flag) = match side {
        Side::Ours => (b'2', "--ours"),
        Side::Theirs => (b'3', "--theirs"),
    };
    if stages.contains(&stage) {
        run(root, &["--literal-pathspecs", "checkout", flag, "--", path])?;
        run(root, &["--literal-pathspecs", "add", "--", path])
    } else {
        run(root, &["--literal-pathspecs", "rm", "-f", "--", path])
    }
}

fn verify_stash(root: &Path, index: u32, id: &str) -> Result<String, String> {
    let entry = format!("stash@{{{index}}}");
    // An index past the end of the reflog is a fatal error even with --quiet.
    if find_commit(root, &entry).ok().flatten().as_deref() != Some(id) {
        return Err(STALE_STASH.into());
    }
    Ok(entry)
}

fn stash_save(root: &Path, message: Option<&str>, include_untracked: bool) -> Result<(), String> {
    let message = message.filter(|message| !message.trim().is_empty());
    if message.is_some_and(|message| message.len() > 16_384) {
        return Err("The stash message exceeds the supported limit.".into());
    }
    let message = message.map(|message| format!("--message={message}"));
    let mut args = vec!["stash", "push"];
    if include_untracked {
        // Stashing would move recovery files out of the worktree.
        let untracked = read(root, &["ls-files", "--others", "--exclude-standard", "-z"])?;
        if untracked
            .split(|byte| *byte == 0 || *byte == b'/')
            .any(lomi_files::is_private_staging_name)
        {
            return Err("The folder contains a file reserved for private file recovery.".into());
        }
        args.push("--include-untracked");
    }
    args.extend(message.as_deref());
    let before = find_commit(root, "refs/stash")?;
    run(root, &args)?;
    if find_commit(root, "refs/stash")? == before {
        return Err("There are no changes to stash.".into());
    }
    Ok(())
}

pub(crate) fn act(root: &str, action: Action) -> Result<(), String> {
    if let Action::AmendCommit { message, .. } = &action {
        local::validate_commit_message(message)?;
    }
    let _operation = super::mutation_guard(root)?;
    let root = super::repository(root)?;
    let root = root.as_path();
    match action {
        Action::SwitchBranch { name } => {
            existing(root, &full_name("refs/heads/", &name)?)?;
            run(
                root,
                &["switch", "--no-guess", "--no-overwrite-ignore", &name],
            )
        }
        Action::TrackBranch { remote, name } => {
            configured_remote(root, &remote)?;
            full_name("refs/heads/", &name)?;
            let start = full_name("refs/remotes/", &format!("{remote}/{name}"))?;
            existing(root, &start)?;
            run(
                root,
                &[
                    "switch",
                    "--no-overwrite-ignore",
                    "--create",
                    &name,
                    "--track",
                    &start,
                ],
            )
        }
        Action::CreateBranch { name, from, switch } => {
            full_name("refs/heads/", &name)?;
            let from = from.map(|id| commit_id(root, &id)).transpose()?;
            let mut args = if switch {
                vec![
                    "switch",
                    "--no-overwrite-ignore",
                    "--no-track",
                    "--create",
                    &name,
                ]
            } else {
                vec!["branch", "--no-track", &name]
            };
            args.extend(from.as_deref());
            run(root, &args)
        }
        Action::RenameBranch { from, to } => {
            full_name("refs/heads/", &from)?;
            full_name("refs/heads/", &to)?;
            run(root, &["branch", "-m", &from, &to])
        }
        Action::DeleteBranch { name, force } => {
            full_name("refs/heads/", &name)?;
            run(root, &["branch", if force { "-D" } else { "-d" }, &name])
        }
        Action::DeleteRemoteBranch { remote, name } => {
            configured_remote(root, &remote)?;
            let reference = full_name("refs/heads/", &name)?;
            run(root, &["push", "--delete", "--", &remote, &reference])
        }
        Action::PublishBranch { remote } => {
            configured_remote(root, &remote)?;
            super::checked(root, &["symbolic-ref", "--quiet", "HEAD"])
                .map_err(|_| "Check out a branch before pushing.")?;
            run(root, &["push", "--set-upstream", "--", &remote, "HEAD"])
        }
        Action::Merge { reference } => {
            let target = revision(root, &reference)?;
            let base = super::command(root, &["merge-base", "HEAD", &target])?;
            if base.status.success() {
                let base = String::from_utf8_lossy(&base.stdout);
                reject_overwrites(root, Some(base.trim()), &target)?;
            }
            let name = merge_name(root, &reference)?;
            run_conflicting(
                root,
                &[
                    "merge",
                    "--no-edit",
                    "--no-autostash",
                    "--no-overwrite-ignore",
                    name,
                ],
            )
        }
        Action::Rebase { reference } => {
            let target = revision(root, &reference)?;
            let head = existing(root, "HEAD")?;
            let dirty = super::command(root, &["diff", "--quiet", "HEAD", "--"])?;
            if !dirty.status.success() {
                return Err("Commit or discard tracked changes before rebasing.".into());
            }
            local::reject_rebase_collisions(root, &head, &target)?;
            run_conflicting(root, &["rebase", "--no-autostash", &target])
        }
        Action::ContinueOperation => {
            let current = operation_in_progress(root)?;
            local::reject_private_commit_paths(root)?;
            if current == "merge" {
                // Without cleanup=strip the "# Conflicts:" hint would be committed.
                run_conflicting(root, &["commit", "--no-edit", "--cleanup=strip"])
            } else {
                run_conflicting(root, &[current, "--continue"])
            }
        }
        Action::AbortOperation => run(root, &[operation_in_progress(root)?, "--abort"]),
        Action::SkipOperation => {
            let current = operation_in_progress(root)?;
            if current == "merge" {
                return Err("A merge cannot skip a commit. Continue or abort it.".into());
            }
            run_conflicting(root, &[current, "--skip"])
        }
        Action::ResolveConflict { path, side } => resolve_conflict(root, &path, side),
        Action::AmendCommit { id, message } => {
            expect_head(root, &id)?;
            local::reject_private_commit_paths(root)?;
            run(
                root,
                &["commit", "--amend", "--cleanup=verbatim", "-m", &message],
            )
        }
        Action::UndoCommit { id } => {
            let id = expect_head(root, &id)?;
            let parent = find_commit(root, &format!("{id}^1"))?
                .ok_or("The first commit cannot be undone.")?;
            run(root, &["reset", "--soft", &parent, "--"])
        }
        Action::Reset { branch, id, mode } => {
            let id = commit_id(root, &id)?;
            let current = super::command(root, &["symbolic-ref", "--quiet", "HEAD"])?;
            let current = String::from_utf8_lossy(&current.stdout);
            if current.trim_end() != full_name("refs/heads/", &branch)? {
                return Err("The current branch changed. Refresh and try again.".into());
            }
            if matches!(mode, ResetMode::Hard) {
                reject_overwrites(root, None, &id)?;
            }
            let mode = match mode {
                ResetMode::Soft => "--soft",
                ResetMode::Mixed => "--mixed",
                ResetMode::Hard => "--hard",
            };
            run(root, &["reset", mode, &id, "--"])
        }
        Action::RevertCommit { id } => {
            let id = commit_id(root, &id)?;
            if let Some(parent) = find_commit(root, &format!("{id}^1"))? {
                reject_overwrites(root, Some(&id), &parent)?;
            }
            let mut args = vec!["revert", "--no-edit"];
            if has_parent(root, &id, 2)? {
                args.extend(["-m", "1"]);
            }
            args.push(&id);
            run_conflicting(root, &args)
        }
        Action::CherryPick { id } => {
            let id = commit_id(root, &id)?;
            let parent = find_commit(root, &format!("{id}^1"))?;
            reject_overwrites(root, parent.as_deref(), &id)?;
            let mut args = vec!["cherry-pick"];
            if has_parent(root, &id, 2)? {
                args.extend(["-m", "1"]);
            }
            args.push(&id);
            run_conflicting(root, &args)
        }
        Action::CheckoutCommit { id } => {
            let id = commit_id(root, &id)?;
            run(root, &["switch", "--no-overwrite-ignore", "--detach", &id])
        }
        Action::StashSave {
            message,
            include_untracked,
        } => stash_save(root, message.as_deref(), include_untracked),
        Action::StashApply { index, id } => {
            let entry = verify_stash(root, index, &id)?;
            reject_overwrites(root, Some(&format!("{id}^1")), &id)?;
            run_conflicting(root, &["stash", "apply", &entry])
        }
        Action::StashPop { index, id } => {
            let entry = verify_stash(root, index, &id)?;
            reject_overwrites(root, Some(&format!("{id}^1")), &id)?;
            run_conflicting(root, &["stash", "pop", &entry])
        }
        Action::StashDrop { index, id } => {
            let entry = verify_stash(root, index, &id)?;
            run(root, &["stash", "drop", &entry])
        }
        Action::CreateTag { name, message, id } => {
            full_name("refs/tags/", &name)?;
            let id = commit_id(root, &id)?;
            match message.filter(|message| !message.trim().is_empty()) {
                Some(message) if message.len() > 16_384 => {
                    Err("The tag message exceeds the supported limit.".into())
                }
                Some(message) => run(
                    root,
                    &[
                        "tag",
                        "-a",
                        "--cleanup=whitespace",
                        "-m",
                        &message,
                        &name,
                        &id,
                    ],
                ),
                None => run(root, &["tag", "--no-sign", &name, &id]),
            }
        }
        Action::DeleteTag { name } => {
            full_name("refs/tags/", &name)?;
            run(root, &["tag", "-d", &name])
        }
        Action::PushTag { remote, name } => {
            configured_remote(root, &remote)?;
            let reference = full_name("refs/tags/", &name)?;
            existing(root, &reference)?;
            run(root, &["push", "--", &remote, &reference])
        }
        Action::AddRemote { name, url } => {
            full_name("refs/remotes/", &name)?;
            remote_url(&url)?;
            run(root, &["remote", "add", "--", &name, &url])
        }
        Action::SetRemoteUrl { name, url } => {
            configured_remote(root, &name)?;
            remote_url(&url)?;
            run(root, &["remote", "set-url", "--", &name, &url])
        }
        Action::RemoveRemote { name } => {
            configured_remote(root, &name)?;
            run(root, &["remote", "remove", &name])
        }
    }
}

pub(super) fn init(root: &str) -> Result<(), String> {
    let _operation = super::mutation_guard(root)?;
    if super::status(root)?.is_some() {
        return Err("This folder already belongs to a Git repository.".into());
    }
    super::checked_repository(&crate::files::directory(root)?, &["init"]).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn git(root: &Path, args: &[&str]) -> String {
        let output = super::super::mutation_command(root, args)
            .env(
                "GIT_CONFIG_GLOBAL",
                super::super::observation::null_device(),
            )
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env_remove("GIT_CONFIG_PARAMETERS")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    }

    // Local settings override whatever the developer has configured globally.
    fn configure(root: &Path) {
        for (key, value) in [
            ("user.name", "Lomi Git Test"),
            ("user.email", "lomi-git-test@example.invalid"),
            ("commit.gpgsign", "false"),
            ("tag.gpgsign", "false"),
            ("tag.forceSignAnnotated", "false"),
            ("push.gpgSign", "false"),
            ("core.hooksPath", ".git/disabled-hooks"),
            ("core.autocrlf", "false"),
            ("merge.ff", "true"),
            ("merge.log", "false"),
            ("merge.verifySignatures", "false"),
            ("rebase.updateRefs", "false"),
            ("rerere.enabled", "false"),
            ("push.followTags", "false"),
        ] {
            git(root, &["config", key, value]);
        }
    }

    fn repository() -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        git(root.path(), &["init", "-b", "main"]);
        configure(root.path());
        root
    }

    fn text(path: &Path) -> &str {
        path.to_str().unwrap()
    }

    fn save(root: &Path, file: &str, content: &str, message: &str) -> String {
        fs::write(root.join(file), content).unwrap();
        git(root, &["add", "--", file]);
        git(root, &["commit", "-m", message]);
        head(root)
    }

    fn head(root: &Path) -> String {
        git(root, &["rev-parse", "HEAD"])
    }

    fn apply(root: &Path, action: serde_json::Value) -> Result<(), String> {
        act(text(root), serde_json::from_value(action).unwrap())
    }

    fn ok(root: &Path, action: serde_json::Value) {
        apply(root, action.clone()).unwrap_or_else(|error| panic!("{action}: {error}"));
    }

    fn view(root: &Path) -> serde_json::Value {
        serde_json::to_value(overview(root).unwrap()).unwrap()
    }

    fn state(root: &Path) -> serde_json::Value {
        serde_json::to_value(super::super::status(text(root)).unwrap().unwrap()).unwrap()
    }

    fn content(root: &Path, file: &str) -> String {
        fs::read_to_string(root.join(file)).unwrap()
    }

    #[test]
    fn branch_headers_are_parsed() {
        let parsed = |header: &str| parse_branch_header(format!("{header}\0 M a\0").as_bytes());
        let tracking = |upstream: Option<&str>, ahead, behind| Tracking {
            upstream: upstream.map(str::to_owned),
            ahead,
            behind,
        };
        for header in [
            "## main",
            "## HEAD (no branch)",
            "## No commits yet on main",
        ] {
            assert_eq!(parsed(header), Tracking::default(), "{header}");
        }
        for (header, expected) in [
            ("## main...origin/main", tracking(Some("origin/main"), 0, 0)),
            (
                "## main...origin/main [ahead 1, behind 2]",
                tracking(Some("origin/main"), 1, 2),
            ),
            (
                "## main...origin/main [behind 3]",
                tracking(Some("origin/main"), 0, 3),
            ),
            ("## main...origin/main [gone]", tracking(None, 0, 0)),
            (
                "## No commits yet on main...origin/main [gone]",
                tracking(None, 0, 0),
            ),
        ] {
            assert_eq!(parsed(header), expected, "{header}");
        }
    }

    #[test]
    fn empty_repository_status_overview_and_first_branch() {
        let root = repository();
        let root = root.path();
        let status = state(root);
        assert_eq!(status["branch"], "main");
        assert_eq!(status["detached"], false);
        assert_eq!(status["changes"], serde_json::json!([]));
        assert!(status["operation"].is_null());
        let empty = view(root);
        assert!(empty["head"].is_null() && empty["headMessage"].is_null());
        assert_eq!(empty["branches"], serde_json::json!([]));
        assert_eq!(empty["stashes"], serde_json::json!([]));
        assert_eq!(empty["remotes"], serde_json::json!([]));

        ok(
            root,
            serde_json::json!({"kind":"createBranch","name":"trunk","from":null,"switch":true}),
        );
        assert_eq!(state(root)["branch"], "trunk");
        assert!(init(text(root)).unwrap_err().contains("already belongs"));
        let folder = tempfile::tempdir().unwrap();
        init(text(folder.path())).unwrap();
        assert!(folder.path().join(".git").is_dir());
    }

    #[test]
    fn overview_reports_references_and_redacts_remotes() {
        let root = repository();
        let root = root.path();
        let first = save(root, "a", "1\n", "first");
        git(root, &["tag", "light"]);
        git(root, &["tag", "-a", "-m", "release notes", "v1.0"]);
        git(root, &["tag", "blob", &git(root, &["rev-parse", "HEAD:a"])]);
        for (name, url) in [
            ("my.fork", "https://token@example.invalid/a.git"),
            ("pass", "https://me:secret@example.invalid/b.git?x=@"),
            ("ssh", "ssh://git:secret@example.invalid/c.git"),
            ("scp", "git@example.invalid:d.git"),
        ] {
            git(root, &["remote", "add", name, url]);
        }
        git(root, &["update-ref", "refs/remotes/my.fork/main", &first]);
        git(
            root,
            &[
                "symbolic-ref",
                "refs/remotes/my.fork/HEAD",
                "refs/remotes/my.fork/main",
            ],
        );
        git(root, &["branch", "--set-upstream-to=my.fork/main", "main"]);
        git(root, &["update-ref", "refs/remotes/my.fork/old", &first]);
        git(root, &["branch", "--track", "lost", "my.fork/old"]);
        git(root, &["update-ref", "-d", "refs/remotes/my.fork/old"]);
        let second = save(root, "a", "2\n", "second\n\nbody");

        let value = view(root);
        assert_eq!(value["head"], second.as_str());
        assert_eq!(value["headMessage"], "second\n\nbody");
        assert_eq!(value["headParents"], serde_json::json!([first]));
        let branch = |name: &str| {
            value["branches"]
                .as_array()
                .unwrap()
                .iter()
                .find(|branch| branch["name"] == name)
                .unwrap()
                .clone()
        };
        assert_eq!(branch("main")["ahead"], 1);
        assert_eq!(branch("main")["behind"], 0);
        assert_eq!(branch("main")["current"], true);
        assert_eq!(branch("main")["upstream"], "my.fork/main");
        assert_eq!(branch("lost")["gone"], true);
        assert_eq!(value["remoteBranches"].as_array().unwrap().len(), 1);
        assert_eq!(value["remoteBranches"][0]["name"], "my.fork/main");
        let tags = value["tags"].as_array().unwrap();
        assert_eq!(tags.len(), 2);
        assert!(tags.iter().all(|tag| tag["id"] == first.as_str()));
        assert_eq!(value["limited"], false);
        assert_eq!(
            value["remotes"],
            serde_json::json!([
                {"name":"my.fork","url":"https://example.invalid/a.git"},
                {"name":"pass","url":"https://example.invalid/b.git?x=@"},
                {"name":"ssh","url":"ssh://git@example.invalid/c.git"},
                {"name":"scp","url":"git@example.invalid:d.git"},
            ])
        );
        let status = state(root);
        assert_eq!(status["upstream"], "my.fork/main");
        assert_eq!(status["ahead"], 1);
    }

    #[test]
    fn branches_are_created_switched_renamed_and_deleted() {
        let root = repository();
        let root = root.path();
        let first = save(root, "a", "1\n", "first");
        ok(
            root,
            serde_json::json!({"kind":"createBranch","name":"topic","from":first,"switch":false}),
        );
        ok(
            root,
            serde_json::json!({"kind":"switchBranch","name":"topic"}),
        );
        save(root, "b", "1\n", "topic work");
        ok(
            root,
            serde_json::json!({"kind":"switchBranch","name":"main"}),
        );
        ok(
            root,
            serde_json::json!({"kind":"renameBranch","from":"topic","to":"feature/x"}),
        );
        let delete =
            |force| serde_json::json!({"kind":"deleteBranch","name":"feature/x","force":force});
        assert!(apply(root, delete(false))
            .unwrap_err()
            .contains("not fully merged"));
        ok(root, delete(true));

        // A switch must not overwrite an ignored file.
        git(root, &["switch", "-c", "with-file"]);
        save(root, "ignored", "tracked\n", "track it");
        git(root, &["switch", "main"]);
        fs::write(root.join(".git/info/exclude"), "ignored\n").unwrap();
        fs::write(root.join("ignored"), "precious\n").unwrap();
        assert!(apply(
            root,
            serde_json::json!({"kind":"switchBranch","name":"with-file"})
        )
        .is_err());
        assert_eq!(content(root, "ignored"), "precious\n");

        ok(
            root,
            serde_json::json!({"kind":"checkoutCommit","id":first}),
        );
        assert_eq!(state(root)["detached"], true);
        assert!(apply(
            root,
            serde_json::json!({"kind":"publishBranch","remote":"origin"})
        )
        .is_err());
    }

    #[test]
    fn publish_track_tags_and_remote_deletion_use_a_local_remote() {
        let remote = tempfile::tempdir().unwrap();
        git(remote.path(), &["init", "--bare", "-b", "main"]);
        let root = repository();
        let root = root.path();
        let first = save(root, "a", "1\n", "first");
        let url = text(remote.path());
        ok(
            root,
            serde_json::json!({"kind":"addRemote","name":"origin","url":url}),
        );
        ok(
            root,
            serde_json::json!({"kind":"publishBranch","remote":"origin"}),
        );
        assert_eq!(state(root)["upstream"], "origin/main");

        ok(
            root,
            serde_json::json!({"kind":"createBranch","name":"topic","from":null,"switch":true}),
        );
        ok(
            root,
            serde_json::json!({"kind":"publishBranch","remote":"origin"}),
        );
        git(root, &["switch", "main"]);
        git(root, &["branch", "-D", "topic"]);
        ok(
            root,
            serde_json::json!({"kind":"trackBranch","remote":"origin","name":"topic"}),
        );
        assert_eq!(state(root)["branch"], "topic");
        assert_eq!(state(root)["upstream"], "origin/topic");
        ok(
            root,
            serde_json::json!({"kind":"deleteRemoteBranch","remote":"origin","name":"topic"}),
        );
        assert!(git(remote.path(), &["branch", "--list", "topic"]).is_empty());

        // Signing settings must not turn a lightweight tag into a signed one.
        git(root, &["config", "tag.gpgsign", "true"]);
        ok(
            root,
            serde_json::json!({"kind":"createTag","name":"light","message":null,"id":first}),
        );
        git(root, &["config", "tag.gpgsign", "false"]);
        ok(
            root,
            serde_json::json!({"kind":"createTag","name":"full","message":"# notes","id":first}),
        );
        assert_eq!(git(root, &["cat-file", "-t", "light"]), "commit");
        assert_eq!(git(root, &["cat-file", "-t", "full"]), "tag");
        ok(
            root,
            serde_json::json!({"kind":"pushTag","remote":"origin","name":"full"}),
        );
        assert_eq!(git(remote.path(), &["tag", "--list"]), "full");
        ok(root, serde_json::json!({"kind":"deleteTag","name":"full"}));
        assert_eq!(git(root, &["tag", "--list"]), "light");

        ok(
            root,
            serde_json::json!({"kind":"setRemoteUrl","name":"origin","url":"ssh://[::1]/a.git"}),
        );
        assert_eq!(view(root)["remotes"][0]["url"], "ssh://[::1]/a.git");
        ok(
            root,
            serde_json::json!({"kind":"removeRemote","name":"origin"}),
        );
        assert_eq!(view(root)["remotes"], serde_json::json!([]));
    }

    // `main` edits `both` and `mine`; `other` edits `both` and deletes `mine`.
    fn diverged() -> tempfile::TempDir {
        let root = repository();
        let path = root.path();
        save(path, "both", "base\n", "base");
        save(path, "mine", "base\n", "base two");
        git(path, &["switch", "-c", "other"]);
        git(path, &["rm", "-q", "mine"]);
        save(path, "both", "theirs\n", "other change");
        git(path, &["switch", "main"]);
        fs::write(path.join("mine"), "ours\n").unwrap();
        git(path, &["add", "mine"]);
        save(path, "both", "ours\n", "main change");
        root
    }

    #[test]
    fn merge_conflicts_can_be_aborted_or_resolved() {
        let root = diverged();
        let root = root.path();
        let merge = serde_json::json!({"kind":"merge","reference":"refs/heads/other"});
        let resume = serde_json::json!({"kind":"continueOperation"});
        assert!(apply(root, resume.clone()).is_err());
        assert_eq!(apply(root, merge.clone()).unwrap_err(), CONFLICTS);
        assert_eq!(state(root)["operation"], "merge");
        assert_eq!(apply(root, resume.clone()).unwrap_err(), CONFLICTS);
        assert!(apply(root, serde_json::json!({"kind":"skipOperation"})).is_err());
        ok(root, serde_json::json!({"kind":"abortOperation"}));
        assert!(state(root)["operation"].is_null());

        for (side, both, mine) in [
            ("ours", "ours\n", Some("ours\n")),
            ("theirs", "theirs\n", None),
        ] {
            assert_eq!(apply(root, merge.clone()).unwrap_err(), CONFLICTS);
            for path in ["both", "mine"] {
                ok(
                    root,
                    serde_json::json!({"kind":"resolveConflict","path":path,"side":side}),
                );
            }
            assert!(apply(
                root,
                serde_json::json!({"kind":"resolveConflict","path":"both","side":side})
            )
            .is_err());
            ok(root, resume.clone());
            assert_eq!(content(root, "both"), both);
            assert_eq!(fs::read_to_string(root.join("mine")).ok().as_deref(), mine);
            assert_eq!(view(root)["headMessage"], "Merge branch 'other'");
            assert_eq!(view(root)["headParents"].as_array().unwrap().len(), 2);
            git(root, &["reset", "--hard", "HEAD~1"]);
        }
    }

    #[test]
    fn rebase_conflicts_can_be_aborted_skipped_or_continued() {
        let root = diverged();
        let root = root.path();
        let before = head(root);
        let rebase = serde_json::json!({"kind":"rebase","reference":"refs/heads/other"});
        fs::write(root.join("both"), "dirty\n").unwrap();
        assert!(apply(root, rebase.clone())
            .unwrap_err()
            .contains("before rebasing"));
        git(root, &["restore", "both"]);

        assert_eq!(apply(root, rebase.clone()).unwrap_err(), CONFLICTS);
        assert_eq!(state(root)["operation"], "rebase");
        assert_eq!(state(root)["detached"], true);
        ok(root, serde_json::json!({"kind":"abortOperation"}));
        assert_eq!(head(root), before);

        assert_eq!(apply(root, rebase.clone()).unwrap_err(), CONFLICTS);
        // The first replayed commit conflicts in `mine` only.
        ok(
            root,
            serde_json::json!({"kind":"resolveConflict","path":"mine","side":"theirs"}),
        );
        assert_eq!(
            apply(root, serde_json::json!({"kind":"continueOperation"})).unwrap_err(),
            CONFLICTS
        );
        ok(root, serde_json::json!({"kind":"skipOperation"}));
        assert!(state(root)["operation"].is_null());
        assert_eq!(state(root)["branch"], "main");
    }

    #[test]
    fn cherry_pick_and_revert_handle_merges_and_conflicts() {
        let root = repository();
        let root = root.path();
        let base = save(root, "a", "base\n", "base");
        git(root, &["switch", "-c", "side"]);
        let side = save(root, "b", "side\n", "side");
        git(root, &["switch", "main"]);
        git(root, &["merge", "--no-ff", "--no-edit", "side"]);
        let merge = head(root);

        ok(root, serde_json::json!({"kind":"revertCommit","id":merge}));
        assert!(!root.join("b").exists());
        git(root, &["switch", "-c", "pick", &base]);
        ok(root, serde_json::json!({"kind":"cherryPick","id":merge}));
        assert_eq!(content(root, "b"), "side\n");

        git(root, &["reset", "--hard", &base]);
        save(root, "b", "different\n", "conflicting");
        assert_eq!(
            apply(root, serde_json::json!({"kind":"cherryPick","id":side})).unwrap_err(),
            CONFLICTS
        );
        assert_eq!(state(root)["operation"], "cherry-pick");
        ok(
            root,
            serde_json::json!({"kind":"resolveConflict","path":"b","side":"theirs"}),
        );
        ok(root, serde_json::json!({"kind":"continueOperation"}));
        assert_eq!(content(root, "b"), "side\n");

        let picked = head(root);
        save(root, "b", "later\n", "later");
        assert_eq!(
            apply(root, serde_json::json!({"kind":"revertCommit","id":picked})).unwrap_err(),
            CONFLICTS
        );
        assert_eq!(state(root)["operation"], "revert");
        ok(root, serde_json::json!({"kind":"abortOperation"}));
        assert!(state(root)["operation"].is_null());
    }

    #[test]
    fn amend_undo_and_reset_move_head_as_requested() {
        let root = repository();
        let root = root.path();
        let first = save(root, "a", "1\n", "first");
        assert_eq!(
            apply(root, serde_json::json!({"kind":"undoCommit","id":first})).unwrap_err(),
            "The first commit cannot be undone."
        );
        let second = save(root, "a", "2\n", "second");
        for (id, message) in [(&second, " "), (&first, "stale")] {
            assert!(apply(
                root,
                serde_json::json!({"kind":"amendCommit","id":id,"message":message})
            )
            .is_err());
        }
        ok(
            root,
            serde_json::json!({"kind":"amendCommit","id":second,"message":"# amended"}),
        );
        assert_eq!(view(root)["headMessage"], "# amended");
        assert!(apply(root, serde_json::json!({"kind":"undoCommit","id":second})).is_err());
        let amended = head(root);
        ok(root, serde_json::json!({"kind":"undoCommit","id":amended}));
        assert_eq!(head(root), first);
        assert_eq!(git(root, &["diff", "--cached", "--name-only"]), "a");

        for (mode, staged, worktree) in [
            ("soft", "a", "2\n"),
            ("mixed", "", "2\n"),
            ("hard", "", "1\n"),
        ] {
            git(root, &["reset", "--hard", &second]);
            ok(
                root,
                serde_json::json!({"kind":"reset","branch":"main","id":first,"mode":mode}),
            );
            assert_eq!(head(root), first);
            assert_eq!(git(root, &["diff", "--cached", "--name-only"]), staged);
            assert_eq!(content(root, "a"), worktree);
        }
    }

    #[test]
    fn incoming_changes_never_replace_untracked_files() {
        let root = repository();
        let root = root.path();
        let base = save(root, "a", "1\n", "base");
        git(root, &["switch", "-c", "other"]);
        let secret = save(root, ".env", "incoming\n", "track the settings");
        save(root, "README", "1\n", "add a readme");
        git(root, &["mv", "README", "readme"]);
        git(root, &["commit", "-m", "rename"]);
        git(root, &["switch", "main"]);
        save(root, ".gitignore", ".env\n", "ignore the settings");
        fs::write(root.join(".env"), "precious\n").unwrap();
        let before = head(root);
        for action in [
            serde_json::json!({"kind":"merge","reference":"refs/heads/other"}),
            serde_json::json!({"kind":"cherryPick","id":secret}),
            serde_json::json!({"kind":"reset","branch":"main","id":secret,"mode":"hard"}),
        ] {
            let error = apply(root, action.clone()).unwrap_err();
            assert!(error.contains("not tracked by Git"), "{action}: {error}");
            assert_eq!(content(root, ".env"), "precious\n");
            assert_eq!(head(root), before);
        }
        fs::remove_file(root.join(".env")).unwrap();
        ok(
            root,
            serde_json::json!({"kind":"merge","reference":"refs/heads/other"}),
        );
        assert_eq!(content(root, ".env"), "incoming\n");

        // A rename that only changes case is not a collision.
        git(root, &["reset", "--hard", &base]);
        save(root, "README", "1\n", "add a readme");
        git(root, &["switch", "-c", "lower"]);
        git(root, &["mv", "README", "readme"]);
        git(root, &["commit", "-m", "rename"]);
        git(root, &["switch", "main"]);
        save(root, "a", "2\n", "diverge");
        ok(
            root,
            serde_json::json!({"kind":"merge","reference":"refs/heads/lower"}),
        );
    }

    #[test]
    fn stashes_are_checked_by_id() {
        let root = repository();
        let root = root.path();
        save(root, "a", "1\n", "first");
        let save_stash =
            serde_json::json!({"kind":"stashSave","message":"-wip","includeUntracked":true});
        assert_eq!(
            apply(root, save_stash.clone()).unwrap_err(),
            "There are no changes to stash."
        );
        fs::write(root.join("a"), "2\n").unwrap();
        fs::write(root.join("new"), "new\n").unwrap();
        ok(root, save_stash);
        assert!(!root.join("new").exists());
        let stash = view(root)["stashes"][0].clone();
        assert_eq!(stash["index"], 0);
        assert_eq!(stash["message"], "On main: -wip");
        let action =
            |kind: &str, id: &serde_json::Value| serde_json::json!({"kind":kind,"index":0,"id":id});
        for stale in [
            action("stashDrop", &head(root).into()),
            serde_json::json!({"kind":"stashDrop","index":7,"id":stash["id"]}),
        ] {
            assert_eq!(apply(root, stale).unwrap_err(), STALE_STASH);
        }
        ok(root, action("stashApply", &stash["id"]));
        assert_eq!(content(root, "a"), "2\n");
        git(root, &["reset", "--hard"]);
        fs::remove_file(root.join("new")).unwrap();

        save(root, "a", "3\n", "third");
        assert_eq!(
            apply(root, action("stashPop", &stash["id"])).unwrap_err(),
            CONFLICTS
        );
        git(root, &["reset", "--hard"]);
        let _ = fs::remove_file(root.join("new"));
        ok(root, action("stashDrop", &stash["id"]));
        assert_eq!(view(root)["stashes"], serde_json::json!([]));

        fs::write(
            root.join(".lomi-desktop-0123456789abcdef0123456789abcdef.tmp"),
            "recovery",
        )
        .unwrap();
        assert!(apply(
            root,
            serde_json::json!({"kind":"stashSave","message":null,"includeUntracked":true})
        )
        .unwrap_err()
        .contains("private file recovery"));
    }

    #[test]
    fn history_hides_stashes_and_chat_snapshots_but_keeps_a_detached_head() {
        let root = repository();
        let root = root.path();
        let first = save(root, "a", "1\n", "first");
        fs::write(root.join("a"), "stashed\n").unwrap();
        git(root, &["stash", "push"]);
        let tree = git(root, &["rev-parse", "HEAD^{tree}"]);
        let snapshot = git(root, &["commit-tree", &tree, "-m", "snapshot"]);
        git(
            root,
            &["update-ref", "refs/lomi/chat/t/1/before", &snapshot],
        );
        git(root, &["switch", "--detach"]);
        let detached = save(root, "a", "2\n", "detached");

        let page = history::history(root, None, 0, None).unwrap();
        let page = serde_json::to_value(page).unwrap();
        let ids: Vec<_> = page["commits"]
            .as_array()
            .unwrap()
            .iter()
            .map(|commit| commit["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, [detached.as_str(), first.as_str()]);
    }

    #[test]
    fn option_like_and_malformed_input_is_rejected() {
        let root = repository();
        let root = root.path();
        let first = save(root, "a", "1\n", "first");
        git(root, &["remote", "add", "origin", "../nowhere"]);
        for name in ["-D", "HEAD", "a..b", "a b", "a~1", "@{-1}", ""] {
            for action in [
                serde_json::json!({"kind":"createBranch","name":name,"from":null,"switch":false}),
                serde_json::json!({"kind":"switchBranch","name":name}),
                serde_json::json!({"kind":"deleteBranch","name":name,"force":true}),
                serde_json::json!({"kind":"createTag","name":name,"message":null,"id":first}),
                serde_json::json!({"kind":"addRemote","name":name,"url":"../x"}),
            ] {
                assert!(apply(root, action.clone()).is_err(), "{action}");
            }
        }
        for reference in ["main", "--abort", "HEAD~1", "refs/heads/main~1", "abc123"] {
            assert!(
                apply(
                    root,
                    serde_json::json!({"kind":"merge","reference":reference})
                )
                .is_err(),
                "{reference}"
            );
        }
        for url in ["", "-u", "ext::sh -c id", "ext::id", "fd::7", "a\nb"] {
            assert!(remote_url(url).is_err(), "{url}");
        }
        for action in [
            serde_json::json!({"kind":"reset","branch":"main","id":"HEAD","mode":"hard"}),
            serde_json::json!({"kind":"reset","branch":"other","id":head(root),"mode":"hard"}),
            serde_json::json!({"kind":"cherryPick","id":"0".repeat(40)}),
            serde_json::json!({"kind":"resolveConflict","path":"../a","side":"ours"}),
            serde_json::json!({"kind":"pushTag","remote":"--all","name":"x"}),
        ] {
            assert!(apply(root, action.clone()).is_err(), "{action}");
        }
        assert!(serde_json::from_value::<Action>(
            serde_json::json!({"kind":"switchBranch","name":"a","extra":1})
        )
        .is_err());
    }
}
