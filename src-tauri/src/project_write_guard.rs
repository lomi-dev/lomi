//! Process-local admission for Lomi project writes. External editors and PTYs
//! do not participate; effect CAS still requires the filesystem broker's proof.
use std::{
    collections::HashMap,
    fs::{self, File},
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};

const STOP_RUN: &str = "Stop the active coding run before changing files in this project.";
#[cfg(test)]
const BUSY: &str = "Wait for the current file operation to finish before starting this coding run.";
const UNAVAILABLE: &str = "Project write admission is unavailable.";
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ObjectId {
    device: u64,
    inode: u64,
}
#[cfg(unix)]
fn object(meta: &fs::Metadata) -> ObjectId {
    use std::os::unix::fs::MetadataExt;
    ObjectId {
        device: meta.dev(),
        inode: meta.ino(),
    }
}
#[cfg(not(unix))]
fn object(_: &fs::Metadata) -> ObjectId {
    ObjectId {
        device: 0,
        inode: 0,
    }
}
struct Root {
    path: PathBuf,
    file: File,
    identity: ObjectId,
    ancestry: Vec<ObjectId>,
}
impl Root {
    #[cfg(test)]
    fn open(path: &Path) -> Result<Self, String> {
        #[cfg(not(unix))]
        {
            let _ = path;
            return Err("Coding project leases are unavailable on this platform.".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            let path = path
                .canonicalize()
                .map_err(|_| "Cannot resolve the coding project directory.")?;
            let mut options = fs::OpenOptions::new();
            options
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC);
            let file = options
                .open(&path)
                .map_err(|_| "Cannot retain the coding project directory.")?;
            let meta = file.metadata().map_err(|_| UNAVAILABLE)?;
            if !meta.is_dir() {
                return Err("The coding project must be a directory.".into());
            }
            let identity = object(&meta);
            let ancestry = directories(&path)?;
            let root = Self {
                path,
                file,
                identity,
                ancestry,
            };
            root.check()?;
            Ok(root)
        }
    }
    fn check(&self) -> Result<(), String> {
        let current = fs::symlink_metadata(&self.path).map_err(|_| STOP_RUN)?;
        let retained = self.file.metadata().map_err(|_| STOP_RUN)?;
        if !current.is_dir()
            || current.file_type().is_symlink()
            || object(&current) != self.identity
            || object(&retained) != self.identity
        {
            return Err(STOP_RUN.into());
        }
        Ok(())
    }
}
#[derive(Clone)]
struct Scope {
    path: PathBuf,
    directories: Vec<ObjectId>,
}
impl Scope {
    fn resolve(path: &Path) -> Result<Self, String> {
        if !path.is_absolute()
            || path
                .components()
                .any(|part| matches!(part, Component::ParentDir | Component::CurDir))
        {
            return Err("File write destinations must have an absolute resolved path.".into());
        }
        let mut existing = path;
        let mut suffix = Vec::new();
        loop {
            match fs::symlink_metadata(existing) {
                Ok(_) => break,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    suffix.push(existing.file_name().ok_or(UNAVAILABLE)?.to_owned());
                    existing = existing.parent().ok_or(UNAVAILABLE)?;
                }
                Err(_) => return Err(UNAVAILABLE.into()),
            }
        }
        // A dangling or cyclic symlink is an error, not an unowned future path.
        let canonical = existing
            .canonicalize()
            .map_err(|_| "Cannot establish file write destination ownership.")?;
        if !suffix.is_empty() && !canonical.is_dir() {
            return Err("The file write parent is not a directory.".into());
        }
        let mut resolved = canonical.clone();
        for part in suffix.iter().rev() {
            resolved.push(part);
        }
        let ancestor = if canonical.is_dir() {
            canonical.as_path()
        } else {
            canonical.parent().ok_or(UNAVAILABLE)?
        };
        Ok(Self {
            path: resolved,
            directories: directories(ancestor)?,
        })
    }
    fn overlaps(&self, root: &Root) -> bool {
        overlap(&self.path, &root.path)
            || self.directories.contains(&root.identity)
            || fs::metadata(&self.path)
                .is_ok_and(|m| m.is_dir() && root.ancestry.contains(&object(&m)))
    }
}
fn directories(path: &Path) -> Result<Vec<ObjectId>, String> {
    path.ancestors()
        .map(|ancestor| {
            let meta = fs::metadata(ancestor).map_err(|_| UNAVAILABLE)?;
            if !meta.is_dir() {
                return Err(UNAVAILABLE.into());
            }
            Ok(object(&meta))
        })
        .collect()
}
fn overlap(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}
struct ActiveLease {
    root: Arc<Root>,
    #[cfg(test)]
    run: String,
    #[cfg(test)]
    generation: u64,
}
#[derive(Default)]
struct Registry {
    sequence: u64,
    recovery_ceilings: usize,
    leases: HashMap<u64, ActiveLease>,
    writes: HashMap<u64, Option<Vec<Scope>>>,
}
type Shared = Arc<Mutex<Registry>>;
static REGISTRY: OnceLock<Shared> = OnceLock::new();
fn shared() -> Shared {
    REGISTRY
        .get_or_init(|| Arc::new(Mutex::new(Registry::default())))
        .clone()
}

impl Registry {
    fn token(&mut self) -> Result<u64, String> {
        self.sequence = self.sequence.checked_add(1).ok_or(UNAVAILABLE)?;
        Ok(self.sequence)
    }
    fn check_roots(&self) -> Result<(), String> {
        // Namespace drift cannot be safely attributed to one new pathname. Keep
        // all Lomi mutations fenced until the owning run is explicitly stopped.
        for active in self.leases.values() {
            active.root.check()?;
        }
        Ok(())
    }
}
#[cfg(test)]
pub(crate) struct Lease {
    registry: Shared,
    token: u64,
    root: Arc<Root>,
    run: String,
    generation: u64,
}

pub(crate) struct WriteAdmission {
    registry: Shared,
    token: u64,
}

/// Blocks all local writes and managed project leases while a persisted Host
/// writer participant remains unresolved.
#[cfg(test)]
pub(crate) struct RecoveryCeiling {
    registry: Shared,
}

#[cfg(test)]
impl Drop for RecoveryCeiling {
    fn drop(&mut self) {
        if let Ok(mut state) = self.registry.lock() {
            state.recovery_ceilings = state.recovery_ceilings.saturating_sub(1);
        }
    }
}

#[cfg(test)]
fn install_recovery_ceiling_in(registry: Shared) -> Result<RecoveryCeiling, String> {
    let mut state = registry.lock().map_err(|_| UNAVAILABLE)?;
    state.recovery_ceilings = state.recovery_ceilings.checked_add(1).ok_or(UNAVAILABLE)?;
    drop(state);
    Ok(RecoveryCeiling { registry })
}

#[cfg(test)]
impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut state) = self.registry.lock() {
            state.leases.remove(&self.token);
        }
    }
}
impl Drop for WriteAdmission {
    fn drop(&mut self) {
        if let Ok(mut state) = self.registry.lock() {
            state.writes.remove(&self.token);
        }
    }
}
#[cfg(test)]
pub(crate) fn activate(root: &Path, run: &str, generation: u64) -> Result<Lease, String> {
    activate_in(shared(), root, run, generation)
}
#[cfg(test)]
fn activate_in(registry: Shared, path: &Path, run: &str, generation: u64) -> Result<Lease, String> {
    if run.is_empty() || run.len() > 256 || generation == 0 {
        return Err("Invalid coding lease owner.".into());
    }
    let mut state = registry.lock().map_err(|_| UNAVAILABLE)?;
    if state.recovery_ceilings > 0 {
        return Err(STOP_RUN.into());
    }
    state.check_roots()?;
    let root = Arc::new(Root::open(path)?);
    if state.leases.values().any(|active| {
        overlap(&root.path, &active.root.path)
            || root.ancestry.contains(&active.root.identity)
            || active.root.ancestry.contains(&root.identity)
    }) {
        return Err(STOP_RUN.into());
    }
    if state.writes.values().any(|scopes| {
        scopes
            .as_ref()
            .is_none_or(|scopes| scopes.iter().any(|scope| scope.overlaps(&root)))
    }) {
        return Err(BUSY.into());
    }
    let token = state.token()?;
    state.leases.insert(
        token,
        ActiveLease {
            root: root.clone(),
            run: run.into(),
            generation,
        },
    );
    drop(state);
    Ok(Lease {
        registry,
        token,
        root,
        run: run.into(),
        generation,
    })
}

#[cfg(test)]
pub(crate) fn activate_attempt(root: &Path, run: &str, generation: u64) -> Result<Lease, String> {
    #[cfg(target_os = "macos")]
    {
        activate_attempt_in(shared(), root, run, generation)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (root, run, generation);
        Err("Managed native task execution requires the supported macOS host boundary.".into())
    }
}
#[cfg(test)]
fn activate_attempt_in(
    registry: Shared,
    root: &Path,
    run: &str,
    generation: u64,
) -> Result<Lease, String> {
    activate_in(registry, root, run, generation)
}

/// Hold this guard across all staging, replacement, rename and durability I/O.
pub(crate) fn admit(paths: &[&Path]) -> Result<WriteAdmission, String> {
    admit_in(shared(), paths, None, false)
}
/// Broker operations with opaque destinations conservatively fence every project.
pub(crate) fn admit_unscoped() -> Result<WriteAdmission, String> {
    admit_in(shared(), &[], None, true)
}
fn admit_in(
    registry: Shared,
    paths: &[&Path],
    owner: Option<u64>,
    unscoped: bool,
) -> Result<WriteAdmission, String> {
    if !unscoped && (paths.is_empty() || paths.len() > 128) {
        return Err("Invalid file write admission scope.".into());
    }
    let mut state = registry.lock().map_err(|_| UNAVAILABLE)?;
    if state.recovery_ceilings > 0 {
        return Err(STOP_RUN.into());
    }
    state.check_roots()?;
    let scopes = if unscoped {
        None
    } else {
        Some(
            paths
                .iter()
                .map(|path| Scope::resolve(path))
                .collect::<Result<Vec<_>, _>>()?,
        )
    };
    if let Some(owner) = owner {
        let active = state.leases.get(&owner).ok_or(STOP_RUN)?;
        if scopes.as_ref().is_none_or(|scopes| {
            scopes.iter().any(|scope| {
                !scope.path.starts_with(&active.root.path)
                    || !scope.directories.contains(&active.root.identity)
            })
        }) {
            return Err("The coding effect is outside its retained project lease.".into());
        }
    }
    if state.leases.iter().any(|(id, active)| {
        Some(*id) != owner
            && scopes
                .as_ref()
                .is_none_or(|scopes| scopes.iter().any(|s| s.overlaps(&active.root)))
    }) {
        return Err(STOP_RUN.into());
    }
    let token = state.token()?;
    state.writes.insert(token, scopes);
    drop(state);
    Ok(WriteAdmission { registry, token })
}
#[cfg(test)]
impl Lease {
    pub(crate) fn check(&self, run: &str, generation: u64) -> Result<(), String> {
        let state = self.registry.lock().map_err(|_| UNAVAILABLE)?;
        let active = state.leases.get(&self.token).ok_or(STOP_RUN)?;
        if run != self.run
            || generation != self.generation
            || active.run != run
            || active.generation != generation
        {
            return Err(STOP_RUN.into());
        }
        drop(state);
        self.root.check()
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn registry() -> Shared {
        Arc::new(Mutex::new(Registry::default()))
    }

    #[test]
    fn managed_attempt_lease_blocks_local_writes_and_releases_after_drop() {
        let project = tempfile::tempdir().unwrap();
        let project_path = project.path();
        let path = project_path.join("managed.txt");
        let registry = registry();

        let lease = activate_attempt_in(registry.clone(), project_path, "task-local", 1).unwrap();
        assert!(lease.check("task-local", 1).is_ok());
        assert!(admit_in(registry.clone(), &[&path], None, false).is_err());

        drop(lease);
        assert!(admit_in(registry, &[&path], None, false).is_ok());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn managed_attempt_entry_point_uses_the_local_project_fence() {
        let project = tempfile::tempdir().unwrap();
        let path = project.path().join("managed.txt");

        let lease = activate_attempt(project.path(), "task-local-entry", 1).unwrap();
        assert!(admit(&[&path]).is_err());

        drop(lease);
        assert!(admit(&[&path]).is_ok());
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn managed_attempt_entry_point_denies_unqualified_platforms() {
        let project = tempfile::tempdir().unwrap();
        assert!(activate_attempt(project.path(), "task-unsupported", 1).is_err());
    }

    #[test]
    fn recovery_ceiling_blocks_attempt_leases_and_local_writes() {
        let project = tempfile::tempdir().unwrap();
        let project_path = project.path();
        let path = project_path.join("managed.txt");
        let registry = registry();
        let ceiling = install_recovery_ceiling_in(registry.clone()).unwrap();

        assert!(activate_attempt_in(registry.clone(), project_path, "task-local", 1).is_err());
        assert!(admit_in(registry, &[&path], None, false).is_err());

        drop(ceiling);
    }
}
