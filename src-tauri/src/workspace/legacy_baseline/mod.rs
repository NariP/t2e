pub(crate) mod inbox;
pub(crate) mod jobs;
pub(crate) mod on_demand;
pub(crate) mod other_files;
pub(crate) mod today;
pub(crate) mod workspace;

use crate::err as error;
use rusqlite::Connection;

type Result<T> = std::result::Result<T, String>;

pub(crate) fn run(db: &mut Connection) -> Result<()> {
    db.execute_batch("
        CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))), kind TEXT NOT NULL, name TEXT NOT NULL, org TEXT NOT NULL, path TEXT UNIQUE, connected INTEGER NOT NULL DEFAULT 1, memory TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))), space TEXT NOT NULL REFERENCES spaces(id),title TEXT NOT NULL,draft TEXT NOT NULL DEFAULT '',archived INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX IF NOT EXISTS threads_by_space ON threads(space,archived);
        CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,role TEXT NOT NULL,body TEXT NOT NULL, rating TEXT NOT NULL DEFAULT '',feedback TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS permissions(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,mode TEXT NOT NULL CHECK(mode IN ('ask','risky','allow')));
        CREATE TABLE IF NOT EXISTS memories(id INTEGER PRIMARY KEY,space TEXT NOT NULL REFERENCES spaces(id), category TEXT NOT NULL CHECK(category IN ('note','run','decision','observation')),body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS memories_by_space ON memories(space,id);
        CREATE TABLE IF NOT EXISTS thread_run_settings(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE, request TEXT NOT NULL, settings TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS deliveries(request TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,text TEXT NOT NULL,state TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS messages_by_thread ON messages(thread,id);
        CREATE INDEX IF NOT EXISTS deliveries_by_thread ON deliveries(thread,state);
        CREATE TABLE IF NOT EXISTS message_attachments(message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,digest TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(message,digest,name));").map_err(error)?;
    workspace::media(db)?;
    db.execute_batch(workspace::EXTERNAL_LOGS).map_err(error)?;
    workspace::approvals(db)?;
    db.execute_batch(workspace::WORKFLOWS).map_err(error)?;
    db.execute_batch(workspace::PROJECT_FOLDERS)
        .map_err(error)?;
    db.execute_batch(workspace::SCRATCH).map_err(error)?;
    db.execute_batch(workspace::DECISIONS).map_err(error)?;
    db.execute_batch(workspace::RESTART).map_err(error)?;
    db.execute_batch(workspace::MEMORY_PROPOSALS)
        .map_err(error)?;
    db.execute_batch(workspace::RUNNER_SWITCHES)
        .map_err(error)?;
    db.execute_batch(workspace::FLOWS).map_err(error)?;
    db.execute_batch(workspace::PEER_REVIEWS).map_err(error)?;
    db.execute_batch(workspace::HISTORY).map_err(error)?;
    db.execute_batch(workspace::BRIDGE).map_err(error)?;
    db.execute_batch(workspace::RUN_LESSONS).map_err(error)?;
    workspace::add_thread_session_profile(db)?;
    db.execute_batch(workspace::RUNNER_PROFILES)
        .map_err(error)?;
    workspace::message_versions(db)?;
    workspace::add_message_columns(db)?;
    workspace::decision_places(db)?;
    workspace::migrate_memories(db)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS renderer_queue_submissions(request TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,body TEXT NOT NULL,row_id INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS renderer_submissions(request TEXT PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE);
        CREATE TABLE IF NOT EXISTS thread_activity(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,updated TEXT NOT NULL);
        CREATE TRIGGER IF NOT EXISTS renderer_thread_created AFTER INSERT ON threads BEGIN
        INSERT INTO thread_activity VALUES(new.id,strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
        DROP TRIGGER IF EXISTS renderer_message_added;").map_err(error)?;
    today::setup(db)?;
    db.execute_batch(workspace::CONVERSATION_CONTEXT)
        .map_err(error)?;
    db.execute_batch(workspace::RUN_CONTEXT).map_err(error)?;
    workspace::relay(db)?;
    db.execute_batch(workspace::FOLLOWUPS).map_err(error)?;
    db.execute_batch(workspace::FOLLOWUP_LINKS).map_err(error)?;
    workspace::tasks(db)?;
    db.execute_batch(workspace::JOURNAL).map_err(error)?;
    db.execute_batch(workspace::REMINDERS).map_err(error)?;
    db.execute_batch(workspace::PROJECT_WORKTREES)
        .map_err(error)?;
    db.execute_batch(workspace::RUN_RECORDS).map_err(error)?;
    workspace::imported_folders(db)?;
    workspace::detail_versions(db)?;
    jobs::usage(db)?;
    db.execute_batch(workspace::TICKETS).map_err(error)?;
    inbox::setup(db)?;
    db.execute_batch(workspace::CUSTOM_PROVIDERS)
        .map_err(error)?;
    jobs::swarm_boards(db)?;
    jobs::runs(db)?;
    today::autonomy(db)?;
    jobs::routines(db)?;
    db.execute_batch(workspace::SKILL_IMPROVEMENT)
        .map_err(error)?;
    workspace::bot_profiles(db)?;
    db.execute_batch(workspace::BACKGROUND_COMMANDS)
        .map_err(error)?;
    db.execute_batch(workspace::RENDERER_CATALOG)
        .map_err(error)?;
    on_demand::setup(db)
}
