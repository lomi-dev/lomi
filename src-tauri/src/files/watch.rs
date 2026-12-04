use notify::{event::ModifyKind, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{mpsc, Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, Manager, Resource, ResourceId, Webview, Window};

struct DirectoryWatch {
    _watcher: Arc<Mutex<RecommendedWatcher>>,
}

impl Resource for DirectoryWatch {}

fn changed_directories(
    event: notify::Result<notify::Event>,
    directories: &HashMap<PathBuf, Vec<String>>,
) -> HashSet<String> {
    let Ok(event) = event else {
        return directories.values().flatten().cloned().collect();
    };
    if event.need_rescan() || event.paths.is_empty() {
        return directories.values().flatten().cloned().collect();
    }
    if matches!(
        event.kind,
        EventKind::Access(_) | EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Metadata(_))
    ) {
        return HashSet::new();
    }
    // ReadDirectoryChangesW reports content/attribute writes as Modify(Any).
    // Create, remove and rename have distinct events and still refresh listings.
    #[cfg(windows)]
    if matches!(event.kind, EventKind::Modify(ModifyKind::Any)) {
        return HashSet::new();
    }
    event
        .paths
        .iter()
        .filter(|path| path.file_name().is_none_or(|name| name != ".git"))
        .flat_map(|path| [Some(path.as_path()), path.parent()])
        .flatten()
        .filter_map(|path| directories.get(path))
        .flatten()
        .cloned()
        .collect()
}

fn watch_directories(
    root: &str,
    relatives: Vec<String>,
    on_change: impl Fn(Vec<String>) + Send + 'static,
) -> Result<DirectoryWatch, String> {
    let base = super::inside(root, "")?;
    let mut directories = HashMap::<PathBuf, Vec<String>>::new();
    directories.insert(base.clone(), vec![String::new()]);
    // A changed link or a folder replaced by a link moves the watched target.
    let mut unresolved = Vec::new();
    for relative in relatives.into_iter().filter(|path| !path.is_empty()) {
        unresolved.push((base.join(&relative), relative.clone()));
        // Expanded folders may disappear before their parent's next listing.
        if let Ok(path) = super::inside(root, &relative) {
            if path.is_dir() {
                directories.entry(path).or_default().push(relative);
            }
        }
    }
    let pending = Arc::new(Mutex::new(HashSet::<String>::new()));
    let stale = Arc::new(Mutex::new(HashSet::<String>::new()));
    let (wake, events) = mpsc::sync_channel(1);
    let changed = pending.clone();
    let moved = stale.clone();
    let initial = directories.clone();
    let watched = Arc::new(Mutex::new(directories));
    let directories = watched.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let suspect: HashSet<_> = unresolved
            .iter()
            .filter(|(path, _)| match &event {
                Ok(event) if !event.need_rescan() => event
                    .paths
                    .iter()
                    .any(|changed| *changed != base && path.starts_with(changed)),
                _ => true,
            })
            .map(|(_, relative)| relative.clone())
            .collect();
        let directories = match watched.lock() {
            Ok(watched) => changed_directories(event, &watched),
            Err(_) => return,
        };
        if directories.is_empty() && suspect.is_empty() {
            return;
        }
        if let (Ok(mut pending), Ok(mut moved)) = (changed.lock(), moved.lock()) {
            pending.extend(directories);
            moved.extend(suspect);
            let _ = wake.try_send(());
        }
    })
    .map_err(|error| error.to_string())?;
    for (path, relatives) in &initial {
        if let Err(error) = watcher.watch(path, RecursiveMode::NonRecursive) {
            if path.exists() || relatives.iter().any(String::is_empty) {
                return Err(error.to_string());
            }
        }
    }
    let watcher = Arc::new(Mutex::new(watcher));
    let owner = Arc::downgrade(&watcher);
    let root = root.to_owned();
    std::thread::Builder::new()
        .name("explorer-watch".into())
        .spawn(move || {
            while events.recv().is_ok() {
                // Fixed batches keep continuous writes responsive and bound IPC traffic.
                std::thread::sleep(Duration::from_millis(100));
                let Ok(mut pending) = pending.lock() else {
                    break;
                };
                while events.try_recv().is_ok() {}
                let mut changed: Vec<_> = pending.drain().collect();
                drop(pending);
                let Ok(moved) = stale.lock().map(|mut stale| std::mem::take(&mut *stale)) else {
                    break;
                };
                let Some(watcher) = owner.upgrade() else {
                    break;
                };
                for relative in moved {
                    if retarget(&root, &relative, &directories, &watcher) {
                        changed.push(relative);
                    }
                }
                if !changed.is_empty() {
                    on_change(changed);
                }
            }
        })
        .map_err(|error| error.to_string())?;
    Ok(DirectoryWatch { _watcher: watcher })
}

/// Moves the watch of an expanded folder to its current target. The folder
/// map lock is not held across watcher calls: FSEvents waits for its callback
/// to return.
fn retarget(
    root: &str,
    relative: &str,
    directories: &Mutex<HashMap<PathBuf, Vec<String>>>,
    watcher: &Mutex<RecommendedWatcher>,
) -> bool {
    let target = super::inside(root, relative)
        .ok()
        .filter(|path| path.is_dir());
    let Ok(mut watched) = directories.lock() else {
        return false;
    };
    let old = watched
        .iter()
        .find(|(_, relatives)| relatives.iter().any(|path| path == relative))
        .map(|(path, _)| path.clone());
    if target == old {
        return false;
    }
    let unused = old.filter(|path| {
        let Some(relatives) = watched.get_mut(path) else {
            return false;
        };
        relatives.retain(|path| path != relative);
        relatives.is_empty() && watched.remove(path).is_some()
    });
    let added = target.filter(|path| {
        let relatives = watched.entry(path.clone()).or_default();
        relatives.push(relative.to_owned());
        relatives.len() == 1
    });
    drop(watched);
    let Ok(mut watcher) = watcher.lock() else {
        return true;
    };
    // notify canonicalizes the path to unwatch, so a removed folder or a
    // folder replaced by a link could drop another watch.
    if let Some(path) = unused.filter(|path| path.canonicalize().is_ok_and(|real| real == *path)) {
        let _ = watcher.unwatch(&path);
    }
    if let Some(path) = added {
        let _ = watcher.watch(&path, RecursiveMode::NonRecursive);
    }
    true
}

#[tauri::command]
pub async fn watch_explorer_directories(
    window: Window,
    webview: Webview,
    root: String,
    relatives: Vec<String>,
    on_change: Channel<Vec<String>>,
) -> Result<ResourceId, String> {
    super::main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let watcher = watch_directories(&root, relatives, move |changed| {
            let _ = on_change.send(changed);
        })?;
        Ok(webview.resources_table().add(watcher))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(all(test, unix))]
mod tests {
    use super::watch_directories;
    use std::{
        fs,
        os::unix::fs::symlink,
        path::Path,
        sync::mpsc::{self, Receiver},
        time::{Duration, Instant},
    };

    fn reported(changes: &Receiver<Vec<String>>, relative: &str) -> bool {
        let deadline = Instant::now() + Duration::from_secs(10);
        while let Some(left) = deadline.checked_duration_since(Instant::now()) {
            match changes.recv_timeout(left) {
                Ok(changed) if changed.iter().any(|path| path == relative) => return true,
                Ok(_) => {}
                Err(_) => return false,
            }
        }
        false
    }

    fn settle(changes: &Receiver<Vec<String>>) {
        std::thread::sleep(Duration::from_secs(1));
        while changes.try_recv().is_ok() {}
    }

    fn watch(root: &Path, relative: &str) -> (super::DirectoryWatch, Receiver<Vec<String>>) {
        let (send, changes) = mpsc::channel();
        let watch = watch_directories(
            root.to_str().unwrap(),
            vec![relative.into()],
            move |changed| {
                let _ = send.send(changed);
            },
        )
        .unwrap();
        settle(&changes);
        (watch, changes)
    }

    #[test]
    fn retargeted_folder_link_keeps_updating() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::create_dir_all(root.join("releases/v1")).unwrap();
        fs::create_dir_all(root.join("releases/v2")).unwrap();
        symlink("releases/v1", root.join("current")).unwrap();
        let (_watch, changes) = watch(root, "current");

        fs::remove_file(root.join("current")).unwrap();
        symlink("releases/v2", root.join("current")).unwrap();
        assert!(reported(&changes, "current"), "link change");
        settle(&changes);
        fs::write(root.join("current/new.txt"), "").unwrap();
        assert!(reported(&changes, "current"), "file in new target");
    }

    #[test]
    fn folder_replaced_by_link_keeps_updating() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::create_dir_all(root.join("out")).unwrap();
        fs::create_dir_all(root.join("build/out")).unwrap();
        let (_watch, changes) = watch(root, "out");

        fs::remove_dir(root.join("out")).unwrap();
        symlink("build/out", root.join("out")).unwrap();
        assert!(reported(&changes, "out"), "folder replaced by link");
        settle(&changes);
        fs::write(root.join("out/new.txt"), "").unwrap();
        assert!(reported(&changes, "out"), "file in link target");
    }
}
