use super::super::{error, Result};
use crate::renderer::terminals::Terminals;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::{path::Path, sync::LazyLock, thread, time::Duration};
use uuid::Uuid;

static PROCESS: LazyLock<String> = LazyLock::new(|| Uuid::new_v4().to_string());
const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS worktree_locks(
    ticket INTEGER PRIMARY KEY,process TEXT NOT NULL,root BLOB NOT NULL,owner_thread TEXT NOT NULL,
    command TEXT NOT NULL,acquired_at INTEGER);
    CREATE INDEX IF NOT EXISTS worktree_queue ON worktree_locks(process,root,ticket)";

pub(super) fn heavy(input: &str) -> Option<String> {
    let mut quote = None;
    let mut escaped = false;
    input
        .split(|ch| {
            if escaped {
                escaped = false;
                return false;
            }
            if ch == '\\' && quote != Some('\'') {
                escaped = true;
                return false;
            }
            if let Some(mark) = quote {
                if ch == mark {
                    quote = None
                }
                return false;
            }
            if matches!(ch, '\'' | '"') {
                quote = Some(ch)
            }
            matches!(ch, ';' | '&' | '|' | '\n' | '\r')
        })
        .find_map(|part| {
            let mut words = part.split_whitespace().skip_while(|s| {
                s.contains('=')
                    || matches!(
                        *s,
                        "env" | "command" | "exec" | "time" | "nice" | "sudo" | "npx"
                    )
            });
            let tool = words
                .next()?
                .trim_matches(['\'', '"', '('])
                .rsplit('/')
                .next()?;
            let actions: &[&str] = match tool {
                "cargo" => &[
                    "build", "b", "test", "t", "check", "clippy", "bench", "nextest",
                ],
                "pnpm" | "npm" | "yarn" | "bun" | "vite" => {
                    &["build", "test", "check", "vitest", "jest"]
                }
                "vitest" | "jest" | "pytest" | "tsc" | "xcodebuild" | "make" => {
                    return Some(tool.to_owned())
                }
                "go" | "swift" | "gradle" | "gradlew" | "mvn" => &["build", "test"],
                _ => return None,
            };
            while let Some(word) = words.next() {
                if matches!(
                    word,
                    "--filter" | "-F" | "-C" | "--dir" | "--workspace" | "--prefix"
                ) || (tool == "npm" && word == "-w")
                    || (tool == "yarn" && word == "workspace")
                {
                    words.next();
                    continue;
                }
                if word.starts_with(['-', '+'])
                    || matches!(word, "run" | "exec" | "vite" | "workspace")
                {
                    continue;
                }
                let action = word.trim_matches(['\'', '"', ')']).split(':').next()?;
                return actions
                    .contains(&action)
                    .then(|| format!("{tool} {action}"));
            }
            None
        })
}

pub(super) fn status(db: &Connection, path: &Path) -> Result<Value> {
    let root = path.canonicalize().map_err(error)?;
    db.execute_batch(SCHEMA).map_err(error)?;
    db.query_row(
        "SELECT owner_thread,command,acquired_at,count(*) OVER ()-1
        FROM worktree_locks WHERE process=? AND root=? ORDER BY ticket LIMIT 1",
        params![*PROCESS, root.as_os_str().as_encoded_bytes()],
        |r| {
            Ok(json!({
                "owner_thread":r.get::<_,String>(0)?,"command":r.get::<_,String>(1)?,
                "acquired_at":r.get::<_,Option<i64>>(2)?,"queued_waiters":r.get::<_,i64>(3)?
            }))
        },
    )
    .optional()
    .map_err(error)
    .map(Option::unwrap_or_default)
}

struct WorktreeLock {
    db: Connection,
    ticket: i64,
    acquired: bool,
}
impl WorktreeLock {
    fn enqueue(profile: &Connection, path: &Path, owner: &str, command: &str) -> Result<Self> {
        let root = path.canonicalize().map_err(error)?;
        let mut db = Connection::open(profile.path().ok_or("Missing workspace database.")?)
            .map_err(error)?;
        crate::workspace::model::configure_connection(&db)?;
        db.busy_timeout(Duration::from_secs(5)).map_err(error)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(error)?;
        tx.execute_batch(SCHEMA).map_err(error)?;
        tx.execute(
            "INSERT INTO worktree_locks(process,root,owner_thread,command) VALUES(?,?,?,?)",
            params![
                *PROCESS,
                root.as_os_str().as_encoded_bytes(),
                owner,
                command
            ],
        )
        .map_err(error)?;
        let ticket = tx.last_insert_rowid();
        tx.commit().map_err(error)?;
        let mut lock = Self {
            db,
            ticket,
            acquired: false,
        };
        lock.acquire()?;
        Ok(lock)
    }
    fn acquire(&mut self) -> Result<bool> {
        let first:bool=self.db.query_row("SELECT ticket=(SELECT min(ticket) FROM worktree_locks
            WHERE process=me.process AND root=me.root) FROM worktree_locks me WHERE ticket=? AND process=?",
            params![self.ticket,*PROCESS],|r|r.get(0)).map_err(error)?;
        if first {
            self.db.execute("UPDATE worktree_locks SET acquired_at=unixepoch() WHERE ticket=? AND process=?",params![self.ticket,*PROCESS]).map_err(error)?;
            self.acquired = true;
        }
        Ok(self.acquired)
    }
}
impl Drop for WorktreeLock {
    fn drop(&mut self) {
        let _ = self.db.execute(
            "DELETE FROM worktree_locks WHERE ticket=? AND process=?",
            params![self.ticket, *PROCESS],
        );
    }
}

fn monitor(terminals: &Terminals, id: &str, marker: &[u8]) {
    let mut tail = Vec::new();
    let mut next = 0;
    while let Ok(page) = terminals.read(id, next) {
        if page["running"] != true {
            break;
        }
        let Some(bytes) = page["bytes"].as_array() else {
            break;
        };
        if page["reset"] == true {
            tail.clear()
        }
        tail.extend(bytes.iter().filter_map(|n| n.as_u64().map(|n| n as u8)));
        if tail.windows(marker.len()).any(|window| window == marker) {
            break;
        }
        tail.drain(..tail.len().saturating_sub(marker.len() - 1));
        next = page["next"].as_u64().unwrap_or(next);
        if bytes.len() < 65536 {
            thread::sleep(Duration::from_millis(80))
        }
    }
}

pub(super) fn marked(input: &str, token: Uuid) -> String {
    format!(
        "{{ {}\n}}; (rc=$?; printf '\\036%s %s\\037' '{token}' \"$rc\"; exit $rc)\n",
        input.trim_end()
    )
}

pub(super) fn write(
    db: &Connection,
    root: &Path,
    owner: &str,
    id: &str,
    input: &str,
    command: &str,
) -> Result<Value> {
    write_marked(db, root, owner, id, input, command, Uuid::new_v4())
}

pub(super) fn write_marked(
    db: &Connection,
    root: &Path,
    owner: &str,
    id: &str,
    input: &str,
    command: &str,
    token: Uuid,
) -> Result<Value> {
    if !input.ends_with(['\n', '\r']) || input.trim_end().ends_with('&') {
        return Err(
            "Send a complete foreground build or test command ending with a newline.".into(),
        );
    }
    let terminals = Terminals::shared();
    let mut lock = WorktreeLock::enqueue(db, root, owner, command)?;
    let queued = !lock.acquired;
    let holder = if queued {
        status(db, root)?
    } else {
        Value::Null
    };
    let marked = marked(input, token);
    if marked.len() > 65536 {
        return Err("The build command exceeds the terminal input limit.".into());
    }
    let id = id.to_owned();
    let (send, recv) = std::sync::mpsc::channel();
    thread::Builder::new()
        .spawn(move || {
            while !lock.acquired {
                thread::sleep(Duration::from_millis(120));
                if terminals.project(&id).is_err() || lock.acquire().is_err() {
                    return;
                }
            }
            let result = terminals.write(&id, &marked);
            let sent = result.is_ok();
            let _ = send.send(result);
            if sent {
                monitor(terminals, &id, format!("\x1e{token} ").as_bytes())
            }
            drop(lock);
        })
        .map_err(error)?;
    if queued {
        return Ok(json!({"written":false,"queued":true,"lock":holder}));
    }
    recv.recv().map_err(error)??;
    Ok(json!({"written":true}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_build_and_test_invocations_contend() {
        for cmd in [
            "cargo build",
            "cargo test -p core",
            "cd app && pnpm run build",
            "FOO=1 vite build",
            "pnpm test",
            "pnpm -w build",
            "yarn workspace client test",
            "cargo +stable check",
            "npm run test",
            "env CI=true yarn build",
        ] {
            assert!(heavy(cmd).is_some(), "{cmd}");
        }
        for cmd in [
            "rg 'foo; cargo test --lib'",
            "echo 'done && vite build now'",
            "ls",
            "git status",
            "cat Cargo.toml",
            "rg 'cargo test'",
            "echo cargo build",
            "pnpm --version",
            "cargo fmt",
            "git log --grep=build",
        ] {
            assert!(heavy(cmd).is_none(), "{cmd}");
        }
    }

    #[test]
    fn same_canonical_root_serializes_and_releases_across_sessions() {
        let root = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let db = rusqlite::Connection::open(root.path().join("locks.db")).unwrap();
        let first = WorktreeLock::enqueue(&db, root.path(), "a", "cargo test").unwrap();
        let mut second =
            WorktreeLock::enqueue(&db, &root.path().join("."), "b", "pnpm build").unwrap();
        let third = WorktreeLock::enqueue(&db, other.path(), "c", "vite build").unwrap();
        assert!(first.acquired && third.acquired && !second.acquired);
        let holder = status(&db, root.path()).unwrap();
        assert_eq!(holder["owner_thread"], "a");
        assert_eq!(holder["command"], "cargo test");
        assert!(holder["acquired_at"].is_i64());
        assert_eq!(holder["queued_waiters"], 1);
        drop(first);
        assert!(second.acquire().unwrap());
        assert_eq!(status(&db, root.path()).unwrap()["owner_thread"], "b");
        drop(second);
        assert!(status(&db, root.path()).unwrap().is_null());
    }

    #[cfg(unix)]
    #[test]
    fn shell_echo_does_not_release_the_lock_before_the_command_finishes() {
        let root = tempfile::tempdir().unwrap();
        let db = Connection::open(root.path().join("locks.db")).unwrap();
        let terminals = Terminals::shared();
        let id = terminals
            .start_program(Path::new("/bin/sh"), "local")
            .unwrap();
        terminals
            .write(&id, "PATH=; cargo() { read reply; echo finished; }\n")
            .unwrap();
        write(&db, root.path(), "owner", &id, "cargo test\n", "cargo test").unwrap();
        thread::sleep(Duration::from_millis(200));
        assert_eq!(status(&db, root.path()).unwrap()["owner_thread"], "owner");
        terminals.write(&id, "continue\n").unwrap();
        for _ in 0..100 {
            if status(&db, root.path()).unwrap().is_null() {
                break;
            }
            thread::sleep(Duration::from_millis(30));
        }
        terminals.close(&id).unwrap();
        assert!(status(&db, root.path()).unwrap().is_null());
    }

    #[cfg(unix)]
    #[test]
    fn contended_build_returns_a_queue_receipt_without_blocking_the_caller() {
        let root = tempfile::tempdir().unwrap();
        let db = Connection::open(root.path().join("locks.db")).unwrap();
        let holder = WorktreeLock::enqueue(&db, root.path(), "a", "cargo build").unwrap();
        let terminals = Terminals::shared();
        let id = terminals
            .start_program(Path::new("/bin/sh"), "local")
            .unwrap();
        terminals
            .write(&id, "PATH=; cargo() { echo finished; }\n")
            .unwrap();

        let receipt = write(&db, root.path(), "b", &id, "cargo test\n", "cargo test").unwrap();
        assert_eq!(receipt["queued"], true);
        assert_eq!(receipt["lock"]["owner_thread"], "a");
        assert_eq!(receipt["lock"]["queued_waiters"], 1);
        drop(holder);
        for _ in 0..100 {
            if status(&db, root.path()).unwrap().is_null() {
                break;
            }
            thread::sleep(Duration::from_millis(30));
        }
        let result = super::super::page(&terminals.read(&id, 0).unwrap());
        terminals.close(&id).unwrap();
        assert!(result["text"].as_str().unwrap().contains("cargo test"));
        assert!(status(&db, root.path()).unwrap().is_null());
    }
}
