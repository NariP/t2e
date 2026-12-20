use super::{
    daemon::Daemon,
    request::{is_blocked_app, TargetScope},
};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const MAX_GENERATIONS: usize = 8;
const MAX_NAMESPACES: usize = 64;
const NAMESPACE_TTL: Duration = Duration::from_secs(2 * 60 * 60);
const BUSY: &str = "다른 Mac 앱 제어 요청이 진행 중이에요.";

struct Generation {
    refs: HashSet<String>,
    scope: TargetScope,
}

#[derive(Default)]
pub(super) struct NamespaceData {
    generations: VecDeque<Generation>,
    pub(super) daemon: Option<Daemon>,
    pub(super) pending_events: VecDeque<Value>,
}

impl NamespaceData {
    pub(super) fn scope(&self, reference: &str) -> Result<&TargetScope, String> {
        self.generations
            .iter()
            .rev()
            .find(|generation| generation.refs.contains(reference))
            .map(|generation| &generation.scope)
            .ok_or_else(|| "이 대화에서 새 snapshot을 읽고 반환된 ref를 사용해 주세요.".into())
    }

    pub(super) fn register(&mut self, tree: &Value, scope: TargetScope) {
        self.generations.push_back(Generation {
            refs: collect_refs(tree),
            scope,
        });
        if self.generations.len() > MAX_GENERATIONS {
            self.generations.pop_front();
        }
    }

    pub(super) fn clear(&mut self) {
        self.generations.clear();
    }
}

pub(super) fn append_events(pending: &mut VecDeque<Value>, events: Vec<Value>) {
    const MAX_EVENTS: usize = 16;
    const KINDS: &[&str] = &[
        "window-created",
        "sheet-created",
        "menu-opened",
        "menu-closed",
        "focused-element-changed",
    ];
    for event in events {
        let Some(kind) = event["kind"].as_str().filter(|kind| KINDS.contains(kind)) else {
            continue;
        };
        let Some(app) = event["app"]
            .as_str()
            .filter(|app| !app.is_empty() && app.len() <= 160)
        else {
            continue;
        };
        let bundle = event["bundle_id"].as_str().unwrap_or_default();
        if is_blocked_app(app, bundle) || bundle.len() > 160 {
            continue;
        }
        if pending.len() == MAX_EVENTS {
            pending.pop_front();
        }
        pending.push_back(serde_json::json!({"kind":kind, "app":app, "bundle_id":bundle}));
    }
}

pub(super) fn collect_refs(tree: &Value) -> HashSet<String> {
    fn visit(node: &Value, refs: &mut HashSet<String>) {
        if let Some(r) = node["ref_id"].as_str() {
            if r.starts_with('@') && r.len() < 100 && !r.chars().any(char::is_control) {
                refs.insert(r.into());
            }
        }
        if let Some(children) = node["children"].as_array() {
            for child in children {
                visit(child, refs);
            }
        }
    }
    let mut refs = HashSet::new();
    visit(tree, &mut refs);
    refs
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct NamespaceKey {
    root: PathBuf,
    id: String,
}

struct NamespaceSlot {
    exec_lock: Arc<Mutex<NamespaceData>>,
    last_used: Instant,
    retired: bool,
}

impl NamespaceSlot {
    fn idle(&self) -> bool {
        Arc::strong_count(&self.exec_lock) == 1
    }

    fn stop_daemon(&self) {
        let mut state = self
            .exec_lock
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        drop(state.daemon.take());
    }
}

#[derive(Default)]
pub(super) struct Namespaces(HashMap<NamespaceKey, NamespaceSlot>);

static NAMESPACES: Mutex<Option<Namespaces>> = Mutex::new(None);

fn lock_registry() -> std::sync::MutexGuard<'static, Option<Namespaces>> {
    NAMESPACES.lock().unwrap_or_else(|e| e.into_inner())
}

fn thread_prefix(thread: &str) -> String {
    // A stable prefix lets a thread be cleaned up after restart, including all its org scopes.
    format!("t{}-", &crate::sha256_hex(thread.as_bytes())[..30])
}

fn namespace_id(org: &str, thread: &str) -> String {
    format!(
        "{}{}",
        thread_prefix(thread),
        &crate::sha256_hex(org.as_bytes())[..32]
    )
}

fn sessions_dir(root: &Path) -> Option<PathBuf> {
    let home = root.join("agent-desktop");
    let sessions = home.join("sessions");
    [home, sessions.clone()]
        .iter()
        .all(|path| path.symlink_metadata().is_ok_and(|m| m.is_dir()))
        .then_some(sessions)
}

fn delete_session(root: &Path, id: &str) {
    if let Some(path) = sessions_dir(root) {
        if let Err(error) = fs::remove_dir_all(path.join(id)) {
            if error.kind() != std::io::ErrorKind::NotFound {
                eprintln!("Could not remove Mac app control session: {error}");
            }
        }
    }
}

impl Namespaces {
    fn expire(&mut self, now: Instant) {
        self.0.retain(|key, slot| {
            let expired = now.saturating_duration_since(slot.last_used) >= NAMESPACE_TTL;
            if slot.idle() && (slot.retired || expired) {
                slot.stop_daemon();
                delete_session(&key.root, &key.id);
                return false;
            }
            true
        });
    }

    fn acquire(
        &mut self,
        key: &NamespaceKey,
        now: Instant,
    ) -> Result<Arc<Mutex<NamespaceData>>, String> {
        self.expire(now);
        if let Some(slot) = self.0.get(key) {
            return if slot.retired {
                Err(BUSY.into())
            } else {
                Ok(slot.exec_lock.clone())
            };
        }
        if self.0.len() == MAX_NAMESPACES {
            let oldest = self
                .0
                .iter()
                .filter(|(_, slot)| slot.idle())
                .min_by_key(|(_, slot)| slot.last_used)
                .map(|(key, _)| key.clone())
                .ok_or(BUSY)?;
            if let Some(slot) = self.0.remove(&oldest) {
                slot.stop_daemon();
                delete_session(&oldest.root, &oldest.id);
            }
        }
        let lock = Arc::new(Mutex::new(NamespaceData::default()));
        self.0.insert(
            key.clone(),
            NamespaceSlot {
                exec_lock: lock.clone(),
                last_used: now,
                retired: false,
            },
        );
        Ok(lock)
    }

    fn retire_thread(&mut self, root: &Path, prefix: &str) {
        for (key, slot) in &mut self.0 {
            if key.root == root && key.id.starts_with(prefix) {
                slot.retired = true;
            }
        }
        self.expire(Instant::now());
        if let Some(entries) = sessions_dir(root).and_then(|p| fs::read_dir(p).ok()) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let Some(id) = name.to_str() else { continue };
                if id.strip_prefix(prefix).is_some_and(|suffix| {
                    suffix.len() == 32 && suffix.bytes().all(|b| b.is_ascii_hexdigit())
                }) && !self.0.contains_key(&NamespaceKey {
                    root: root.into(),
                    id: id.into(),
                }) {
                    delete_session(root, id);
                }
            }
        }
    }
}

pub(super) fn with_namespace<T>(
    root: &Path,
    org: &str,
    thread: &str,
    f: impl FnOnce(&str, &mut NamespaceData) -> Result<T, String>,
) -> Result<T, String> {
    let key = NamespaceKey {
        root: root.canonicalize().map_err(|_| "앱 제어 저장 경로 오류")?,
        id: namespace_id(org, thread),
    };
    let lock = lock_registry()
        .get_or_insert_with(Namespaces::default)
        .acquire(&key, Instant::now())?;
    let result = match lock.try_lock() {
        Ok(mut guard) => f(&key.id, &mut guard),
        Err(_) => Err(BUSY.into()),
    };
    let now = Instant::now();
    // Release the execution lock before touching the registry. Holding the Arc
    // until this update keeps eviction from racing with a call finishing.
    let mut registry = lock_registry();
    let namespaces = registry.get_or_insert_with(Namespaces::default);
    if let Some(slot) = namespaces.0.get_mut(&key) {
        slot.last_used = now;
    }
    drop(lock);
    namespaces.expire(now);
    result
}

pub(super) fn clear_thread(root: &Path, thread: &str) {
    if let Ok(root) = root.canonicalize() {
        lock_registry()
            .get_or_insert_with(Namespaces::default)
            .retire_thread(&root, &thread_prefix(thread));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_are_bounded_sanitized_and_scoped_by_namespace() {
        use serde_json::json;
        let dir = tempfile::tempdir().unwrap();
        let notice = |i| json!({"kind":"window-created","app":format!("Fixture {i}"),"bundle_id":"example.fixture","title":"private"});
        with_namespace(dir.path(), "work", "chat", |_, state| {
            let mut events: Vec<_> = (0..18).map(notice).collect();
            events.push(json!({"kind":"window-created","app":"Localized","bundle_id":"com.apple.Passwords"}));
            events.push(json!({"kind":"arbitrary","app":"Fixture"}));
            append_events(&mut state.pending_events, events);
            assert_eq!(state.pending_events.len(), 16);
            assert_eq!(state.pending_events.front().unwrap()["app"], "Fixture 2");
            assert_eq!(state.pending_events.back().unwrap()["app"], "Fixture 17");
            assert!(state.pending_events.iter().all(|event| event.get("title").is_none()));
            Ok(())
        }).unwrap();
        for (org, chat) in [("work", "other"), ("home", "chat")] {
            with_namespace(dir.path(), org, chat, |_, state| {
                assert!(state.pending_events.is_empty());
                Ok(())
            })
            .unwrap();
        }
    }

    #[test]
    fn eviction_and_expiry_remove_session_directories_without_evicting_a_busy_slot() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut namespaces = Namespaces::default();
        let start = Instant::now();
        let key = |i| NamespaceKey {
            root: root.into(),
            id: format!("session-{i}"),
        };
        let path = |i| root.join("agent-desktop/sessions").join(key(i).id);
        let busy = namespaces.acquire(&key(0), start).unwrap();
        for i in 1..MAX_NAMESPACES {
            drop(
                namespaces
                    .acquire(&key(i), start + Duration::from_secs(i as u64))
                    .unwrap(),
            );
            fs::create_dir_all(path(i)).unwrap();
        }
        drop(
            namespaces
                .acquire(&key(MAX_NAMESPACES), start + Duration::from_secs(100))
                .unwrap(),
        );
        assert_eq!(namespaces.0.len(), MAX_NAMESPACES);
        assert!(!path(1).exists());
        assert!(path(2).exists());
        namespaces.expire(start + Duration::from_secs(100) + NAMESPACE_TTL);
        assert_eq!(namespaces.0.len(), 1);
        assert!(!path(2).exists());
        drop(busy);
    }

    #[test]
    fn namespace_contention_does_not_block_other_conversations() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        with_namespace(root, "org", "busy", |_, _| {
            assert!(with_namespace(root, "org", "busy", |_, _| Ok(())).is_err());
            assert!(with_namespace(root, "org", "other", |_, _| Ok(())).is_ok());
            assert!(with_namespace(root, "other", "busy", |_, _| Ok(())).is_ok());
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn retirement_clears_refs_and_disk_for_every_org_in_a_thread() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let path = |org, thread| {
            root.join("agent-desktop/sessions")
                .join(namespace_id(org, thread))
        };
        for (org, thread) in [("work", "chat"), ("home", "chat"), ("work", "other")] {
            fs::create_dir_all(path(org, thread)).unwrap();
        }
        with_namespace(&root, "work", "chat", |_, _| {
            clear_thread(&root, "chat");
            assert!(
                path("work", "chat").exists(),
                "the active process keeps its directory"
            );
            assert!(with_namespace(&root, "work", "chat", |_, _| Ok(())).is_err());
            assert!(
                !path("home", "chat").exists(),
                "sessions from before restart are removed too"
            );
            Ok(())
        })
        .unwrap();
        assert!(!path("work", "chat").exists());
        assert!(path("work", "other").exists());
    }
}
