use super::Result;
use crate::{err as error, workspace::model::table_exists};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};

pub(crate) const EXTERNAL_LOGS: &str = "CREATE TABLE IF NOT EXISTS external_logs(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE, project TEXT NOT NULL,runner TEXT NOT NULL,remote_id TEXT NOT NULL,path TEXT NOT NULL,stamp TEXT NOT NULL DEFAULT '',error TEXT NOT NULL DEFAULT '',UNIQUE(runner,remote_id));
    CREATE TABLE IF NOT EXISTS external_items(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,source_key TEXT NOT NULL,message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,PRIMARY KEY(thread,source_key));";

pub(crate) const WORKFLOWS: &str = "CREATE TABLE IF NOT EXISTS workflow_runs(
    id TEXT PRIMARY KEY, artifact TEXT NOT NULL, org TEXT NOT NULL, thread TEXT NOT NULL,
    body TEXT NOT NULL, state TEXT NOT NULL, updated INTEGER NOT NULL DEFAULT (unixepoch())
); CREATE INDEX IF NOT EXISTS workflow_runs_state ON workflow_runs(state,updated);";

pub(crate) const PROJECT_FOLDERS: &str = "
CREATE TABLE IF NOT EXISTS project_parents(org TEXT PRIMARY KEY,path TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS project_folder_cards(token TEXT PRIMARY KEY REFERENCES tool_approvals(token) ON DELETE CASCADE,decision TEXT NOT NULL UNIQUE,target TEXT NOT NULL,move_files INTEGER NOT NULL DEFAULT 0,stamp TEXT);
CREATE TABLE IF NOT EXISTS project_creations(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,request TEXT NOT NULL,project TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,PRIMARY KEY(thread,request));
CREATE TABLE IF NOT EXISTS project_transfers(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,entry TEXT NOT NULL,project TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,PRIMARY KEY(thread,entry));";

pub(crate) const SCRATCH: &str = "CREATE TABLE IF NOT EXISTS runner_scratch(thread TEXT PRIMARY KEY,due INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS runner_scratch_finished AFTER UPDATE OF state ON deliveries
WHEN NEW.state<>'submitted' BEGIN UPDATE runner_scratch SET due=unixepoch()+604800 WHERE thread=NEW.thread; END;";

pub(crate) const DECISIONS: &str = "CREATE TABLE IF NOT EXISTS thread_decisions(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,source TEXT NOT NULL UNIQUE,root TEXT NOT NULL,kind TEXT NOT NULL,prompt TEXT NOT NULL,choices TEXT NOT NULL,options TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',answer TEXT NOT NULL DEFAULT '',resume TEXT UNIQUE);CREATE INDEX IF NOT EXISTS pending_by_thread ON thread_decisions(thread,state);";

pub(crate) const RESTART: &str = "CREATE TABLE IF NOT EXISTS restart_resumes(request TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS restart_resume_links(target TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,root TEXT NOT NULL);";

pub(crate) const MEMORY_PROPOSALS: &str = "CREATE TABLE IF NOT EXISTS memory_proposals(decision TEXT PRIMARY KEY REFERENCES thread_decisions(id) ON DELETE CASCADE,space TEXT NOT NULL REFERENCES spaces(id),category TEXT NOT NULL,body TEXT NOT NULL);";

pub(crate) const RUNNER_SWITCHES: &str = "CREATE TABLE IF NOT EXISTS runner_switches(source TEXT PRIMARY KEY,target TEXT NOT NULL UNIQUE,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,root TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runner_switch_attempts(root TEXT NOT NULL, runner TEXT NOT NULL, PRIMARY KEY(root, runner));
CREATE TABLE IF NOT EXISTS runner_returns(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,origin TEXT NOT NULL,profile TEXT NOT NULL,settings TEXT NOT NULL,target TEXT NOT NULL,reset INTEGER,since INTEGER NOT NULL);";

pub(crate) const FLOWS: &str = "CREATE TABLE IF NOT EXISTS bot_flows(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,body TEXT NOT NULL);CREATE INDEX IF NOT EXISTS bot_flow_thread ON bot_flows(thread);CREATE TABLE IF NOT EXISTS bot_flow_jobs(request TEXT PRIMARY KEY,flow TEXT NOT NULL REFERENCES bot_flows(id) ON DELETE CASCADE);CREATE TABLE IF NOT EXISTS bot_flow_templates(id TEXT PRIMARY KEY,bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,draft TEXT NOT NULL);";

pub(crate) const PEER_REVIEWS: &str = "CREATE TABLE IF NOT EXISTS peer_reviews(request TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,selection TEXT NOT NULL,snapshot TEXT NOT NULL,stage TEXT NOT NULL,first_reply TEXT NOT NULL DEFAULT ''); CREATE INDEX IF NOT EXISTS peer_reviews_by_thread ON peer_reviews(thread); CREATE TABLE IF NOT EXISTS peer_review_order(request TEXT PRIMARY KEY REFERENCES peer_reviews(request) ON DELETE CASCADE,first_reviewer TEXT NOT NULL CHECK(first_reviewer IN ('claude','codex'))); CREATE TABLE IF NOT EXISTS peer_review_pair(request TEXT PRIMARY KEY REFERENCES peer_reviews(request) ON DELETE CASCADE,first_reviewer TEXT NOT NULL,second_reviewer TEXT NOT NULL);";

pub(crate) const HISTORY: &str = "CREATE TABLE IF NOT EXISTS thread_checkpoints(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,through INTEGER NOT NULL,summary TEXT NOT NULL);CREATE TABLE IF NOT EXISTS thread_compacted(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE);";

pub(crate) const BRIDGE: &str = "CREATE TABLE IF NOT EXISTS thread_context(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,runner TEXT NOT NULL,digest TEXT NOT NULL);CREATE TABLE IF NOT EXISTS thread_context_sections(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,runner TEXT NOT NULL,section TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(thread,runner,section));CREATE TABLE IF NOT EXISTS run_activities(id INTEGER PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,request TEXT NOT NULL,text TEXT NOT NULL,detail TEXT NOT NULL,at INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS run_activities_thread ON run_activities(thread,id);CREATE TABLE IF NOT EXISTS thread_sessions(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,runner TEXT NOT NULL,remote TEXT NOT NULL,profile_id TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS run_models(run TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,model TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS live_decisions(decision TEXT PRIMARY KEY REFERENCES thread_decisions(id) ON DELETE CASCADE,thread TEXT NOT NULL,questions TEXT NOT NULL);";

pub(crate) const RUN_LESSONS: &str = "CREATE TABLE IF NOT EXISTS run_lessons(
    org TEXT NOT NULL,
    space TEXT NOT NULL,
    key TEXT NOT NULL,
    method TEXT NOT NULL,
    status TEXT NOT NULL,
    detail TEXT NOT NULL,
    duration_secs INTEGER,
    updated INTEGER NOT NULL,
    PRIMARY KEY(org, space, key)
);
CREATE INDEX IF NOT EXISTS run_lessons_space ON run_lessons(org, space, updated DESC);";

pub(crate) const CONVERSATION_CONTEXT: &str = "CREATE TABLE IF NOT EXISTS conversation_context(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,used INTEGER,window INTEGER,cached INTEGER,input INTEGER);";

pub(crate) const RUN_CONTEXT: &str = "
CREATE TABLE IF NOT EXISTS renderer_feedback(message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS feedback_order(seq INTEGER PRIMARY KEY,message INTEGER UNIQUE NOT NULL REFERENCES renderer_feedback(message) ON DELETE CASCADE);
INSERT INTO feedback_order(message) SELECT message FROM renderer_feedback WHERE NOT EXISTS(SELECT 1 FROM feedback_order) ORDER BY message;
CREATE TRIGGER IF NOT EXISTS feedback_added AFTER INSERT ON renderer_feedback BEGIN INSERT OR REPLACE INTO feedback_order(message) VALUES(new.message); END;
CREATE TRIGGER IF NOT EXISTS feedback_updated AFTER UPDATE ON renderer_feedback BEGIN DELETE FROM feedback_order WHERE message=old.message; INSERT INTO feedback_order(message) VALUES(new.message); END;
CREATE TABLE IF NOT EXISTS thread_handoff(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS run_outcomes(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,request TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(thread,request));";

pub(crate) const RELAY: &str = "CREATE TABLE IF NOT EXISTS conversation_mail(request TEXT PRIMARY KEY,source TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,target TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,action TEXT NOT NULL,instruction TEXT NOT NULL,queue_request TEXT NOT NULL UNIQUE,state TEXT NOT NULL DEFAULT 'queued',closed INTEGER NOT NULL DEFAULT 0);CREATE INDEX IF NOT EXISTS mail_by_source ON conversation_mail(source);
CREATE TABLE IF NOT EXISTS relay_notices(message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,delivered INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS notices_pending ON relay_notices(thread,delivered,message);";

pub(crate) const FOLLOWUPS: &str = "CREATE TABLE IF NOT EXISTS followups(id INTEGER PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,text TEXT NOT NULL,options TEXT NOT NULL,rank INTEGER NOT NULL,state TEXT NOT NULL DEFAULT 'ready',request TEXT NOT NULL DEFAULT(lower(hex(randomblob(16)))),error TEXT NOT NULL DEFAULT '');CREATE INDEX IF NOT EXISTS followups_order ON followups(thread,state,rank,id);";

pub(crate) const FOLLOWUP_LINKS: &str = "CREATE TRIGGER IF NOT EXISTS followups_forget_reused_submission AFTER INSERT ON followups BEGIN UPDATE renderer_queue_submissions SET row_id=0 WHERE row_id=new.id; END;";

pub(crate) const TASKS: &str = "CREATE TABLE IF NOT EXISTS tasks(request TEXT PRIMARY KEY,parent TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,child TEXT UNIQUE NOT NULL REFERENCES threads(id) ON DELETE CASCADE,prompt TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'ready',finished INTEGER);
CREATE TABLE IF NOT EXISTS task_continuations(request TEXT PRIMARY KEY,child TEXT NOT NULL REFERENCES tasks(child) ON DELETE CASCADE,prompt TEXT NOT NULL,delivery TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS task_envelopes(child TEXT PRIMARY KEY REFERENCES tasks(child) ON DELETE CASCADE,grants TEXT NOT NULL DEFAULT '[]',refs TEXT NOT NULL DEFAULT '[]',updated INTEGER NOT NULL DEFAULT (unixepoch()));
CREATE INDEX IF NOT EXISTS task_continuations_child ON task_continuations(child);
CREATE INDEX IF NOT EXISTS tasks_parent ON tasks(parent);CREATE INDEX IF NOT EXISTS tasks_finished ON tasks(state,finished);";

pub(crate) const TASK_TRIGGERS: &str = "
CREATE TRIGGER IF NOT EXISTS task_ended AFTER UPDATE OF state ON tasks
WHEN NEW.state IN ('failed','cancelled') AND OLD.state<>NEW.state BEGIN
 UPDATE thread_decisions SET state='cancelled' WHERE thread=NEW.child AND state='pending';
 DELETE FROM bot_receipts WHERE child=NEW.child AND status='waiting';
END;
CREATE TRIGGER IF NOT EXISTS task_put_away AFTER UPDATE OF archived ON threads
WHEN NEW.archived=1 AND OLD.archived=0 AND EXISTS(SELECT 1 FROM tasks WHERE child=NEW.id) BEGIN
 UPDATE thread_decisions SET state='cancelled' WHERE thread=NEW.id AND state='pending';
 DELETE FROM bot_receipts WHERE child=NEW.id AND status='waiting';
END;
CREATE TRIGGER IF NOT EXISTS task_restarted AFTER UPDATE OF state ON tasks
WHEN NEW.state='ready' AND NEW.interrupted=1 BEGIN
 UPDATE tasks SET interrupted=0 WHERE request=NEW.request;
END;";

pub(crate) const JOURNAL: &str = "CREATE TABLE IF NOT EXISTS journal_record_keys(key TEXT PRIMARY KEY,entry INTEGER NOT NULL UNIQUE REFERENCES journal(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS journal(id INTEGER PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('todo','journal','memo')),org TEXT NOT NULL,project TEXT REFERENCES spaces(id),day TEXT NOT NULL,tag TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,source INTEGER REFERENCES messages(id) ON DELETE SET NULL,evidence TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS journal_scope_date ON journal(org,day);";

pub(crate) const REMINDERS: &str = "CREATE TABLE IF NOT EXISTS journal_captures(entry INTEGER PRIMARY KEY REFERENCES journal(id) ON DELETE CASCADE,kind TEXT NOT NULL CHECK(kind IN ('idea','reminder')),due INTEGER,delivered INTEGER);
CREATE INDEX IF NOT EXISTS journal_due ON journal_captures(due) WHERE due IS NOT NULL AND delivered IS NULL;
CREATE TABLE IF NOT EXISTS journal_destinations(space TEXT PRIMARY KEY REFERENCES spaces(id),thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE);";

pub(crate) const PROJECT_WORKTREES: &str = "CREATE TABLE IF NOT EXISTS project_worktrees(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE, state TEXT NOT NULL CHECK(state IN ('active','source','removing')))";

pub(crate) const RUN_RECORDS: &str = "CREATE TABLE IF NOT EXISTS automatic_run_records(memory INTEGER PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,origin TEXT NOT NULL CHECK(origin='automatic'),request TEXT NOT NULL UNIQUE,created_at INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS automatic_run_date ON automatic_run_records(created_at);CREATE TABLE IF NOT EXISTS automatic_prune(id INTEGER PRIMARY KEY CHECK(id=1),day INTEGER NOT NULL);";

pub(crate) const TICKETS: &str = "CREATE TABLE IF NOT EXISTS tickets(ticket TEXT PRIMARY KEY,thread TEXT NOT NULL,org TEXT NOT NULL,space TEXT NOT NULL,project INTEGER NOT NULL,kind TEXT NOT NULL,payload TEXT NOT NULL,card TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',message TEXT,error TEXT,result TEXT,boot TEXT,expires INTEGER NOT NULL,created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS tickets_by_thread ON tickets(thread)";

pub(crate) const SKILL_IMPROVEMENT: &str = "CREATE TABLE IF NOT EXISTS prompt_observations(
    message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,org TEXT NOT NULL,
    space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,pattern TEXT NOT NULL,correction INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS repeated_prompts ON prompt_observations(org,space,pattern);
    CREATE TABLE IF NOT EXISTS improvement_proposals(
    id INTEGER PRIMARY KEY,org TEXT NOT NULL,space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    pattern TEXT NOT NULL,target TEXT NOT NULL,patch TEXT NOT NULL,reason TEXT NOT NULL,UNIQUE(org,space,pattern,target));
    CREATE TABLE IF NOT EXISTS improvement_verifications(
    id INTEGER PRIMARY KEY,proposal INTEGER NOT NULL REFERENCES improvement_proposals(id) ON DELETE CASCADE,
    metrics TEXT NOT NULL,created_at INTEGER NOT NULL DEFAULT(unixepoch()));
    CREATE INDEX IF NOT EXISTS proposal_metrics ON improvement_verifications(proposal,id)";

pub(crate) const BACKGROUND_COMMANDS: &str = "CREATE TABLE IF NOT EXISTS background_commands(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,recipe TEXT NOT NULL,script TEXT NOT NULL,cwd TEXT NOT NULL,state TEXT NOT NULL,pid INTEGER,started INTEGER,output TEXT NOT NULL DEFAULT '',code INTEGER);CREATE INDEX IF NOT EXISTS background_queue ON background_commands(state);
CREATE TRIGGER IF NOT EXISTS background_receipt AFTER UPDATE OF state ON background_commands
WHEN old.state IN ('running','starting') AND new.state IN ('complete','failed','interrupted')
BEGIN
    INSERT INTO async_results(thread,kind,target,summary) VALUES(new.thread,'background',new.id,
    new.recipe||' · '||new.state||coalesce(', exit '||new.code,'')||char(10)||substr(new.output,-2000))
    ON CONFLICT(thread,kind,target) DO UPDATE SET summary=excluded.summary;
END;";

pub(crate) const RENDERER_CATALOG: &str =
    "CREATE TABLE IF NOT EXISTS renderer_connectors(id TEXT PRIMARY KEY,body TEXT NOT NULL)";

pub(crate) const RUNNER_PROFILES: &str = "CREATE TABLE IF NOT EXISTS runner_profiles(
    id TEXT PRIMARY KEY,
    runner TEXT NOT NULL,
    label TEXT NOT NULL,
    account_hint TEXT NOT NULL DEFAULT '',
    org_id TEXT,
    is_active INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS runner_profiles_active_idx
    ON runner_profiles(runner) WHERE is_active = 1;";

pub(crate) const CUSTOM_PROVIDERS: &str = "
CREATE TABLE IF NOT EXISTS custom_providers(
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    kind TEXT NOT NULL,
    base_url TEXT NOT NULL,
    default_model TEXT NOT NULL,
    supports_tools INTEGER NOT NULL,
    supports_vision INTEGER NOT NULL,
    supports_code_mode INTEGER NOT NULL,
    is_local INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS custom_provider_profiles(
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES custom_providers(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    vault_key_alias TEXT NOT NULL DEFAULT '',
    org_id TEXT,
    is_active INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS custom_provider_profiles_active_idx
    ON custom_provider_profiles(provider_id) WHERE is_active = 1;
";

pub(crate) const TOOL_APPROVALS: &str = "CREATE TABLE IF NOT EXISTS tool_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,tool TEXT NOT NULL DEFAULT '',call TEXT NOT NULL,ticket TEXT,expires INTEGER NOT NULL)";

const OLD_APPROVALS: [&str; 12] = [
    "app_update_approvals",
    "connector_approvals",
    "deploy_approvals",
    "external_session_approvals",
    "inbox_reply_approvals",
    "migration_approvals",
    "mutual_review_approvals",
    "preview_approvals",
    "project_output_approvals",
    "project_reconnect_approvals",
    "project_manage_approvals",
    "settings_approvals",
];

pub(crate) fn approvals(db: &Connection) -> Result<()> {
    db.execute_batch(TOOL_APPROVALS).map_err(error)?;
    for (column, statement) in [
        (
            "tool",
            "ALTER TABLE tool_approvals ADD COLUMN tool TEXT NOT NULL DEFAULT ''",
        ),
        (
            "ticket",
            "ALTER TABLE tool_approvals ADD COLUMN ticket TEXT",
        ),
    ] {
        let present: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info('tool_approvals') WHERE name=?)",
                [column],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !present {
            db.execute_batch(statement).map_err(error)?;
        }
    }
    let cards: Option<String> = db
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='project_folder_cards'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    if cards.is_some_and(|sql| sql.contains("project_manage_approvals")) {
        db.execute_batch("DROP TABLE project_folder_cards")
            .map_err(error)?;
    }
    expired_approvals(db)
}

pub(crate) fn expired_approvals(db: &Connection) -> Result<()> {
    for table in OLD_APPROVALS {
        if !table_exists(db, table)? {
            continue;
        }
        let live: bool = db
            .query_row(
                &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE expires>=unixepoch())"),
                [],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !live {
            db.execute_batch(&format!("DROP TABLE {table}"))
                .map_err(error)?;
        }
    }
    Ok(())
}

pub(crate) fn media(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS media_objects(digest TEXT PRIMARY KEY, size INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS media_chunks(digest TEXT NOT NULL REFERENCES media_objects(digest) ON DELETE CASCADE, sequence INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(digest,sequence));
 CREATE TABLE IF NOT EXISTS media_links(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,digest TEXT NOT NULL REFERENCES media_objects(digest),name TEXT NOT NULL,PRIMARY KEY(thread,digest,name));
 CREATE INDEX IF NOT EXISTS media_links_by_object ON media_links(digest,thread);
 CREATE TABLE IF NOT EXISTS media_drafts(thread TEXT NOT NULL,digest TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(thread,digest,name),FOREIGN KEY(thread,digest,name) REFERENCES media_links(thread,digest,name) ON DELETE CASCADE);
 CREATE TRIGGER IF NOT EXISTS drop_unused_media AFTER DELETE ON media_links BEGIN
 DELETE FROM media_objects WHERE digest=OLD.digest AND NOT EXISTS(SELECT 1 FROM media_links WHERE digest=OLD.digest); END;").map_err(error)
}

pub(crate) fn message_versions(db: &Connection) -> Result<()> {
    let present: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('messages') WHERE name='edit_version')",
            [],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !present {
        let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
            .map_err(error)?;
        let present:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('messages') WHERE name='edit_version')",[],|r|r.get(0)).map_err(error)?;
        if !present {
            tx.execute_batch(
                "ALTER TABLE messages ADD COLUMN edit_version INTEGER NOT NULL DEFAULT 0",
            )
            .map_err(error)?;
        }
        tx.commit().map_err(error)?;
    }
    db.execute_batch("CREATE INDEX IF NOT EXISTS messages_by_edit ON messages(thread,edit_version)")
        .map_err(error)
}

pub(crate) fn decision_places(db: &Connection) -> Result<()> {
    let placed = |db: &Connection| {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('thread_decisions') WHERE name='placed')",
            [],
            |r| r.get::<_, bool>(0),
        )
        .map_err(error)
    };
    if !placed(db)? {
        let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
            .map_err(error)?;
        if !placed(&tx)? {
            tx.execute_batch("ALTER TABLE thread_decisions ADD COLUMN placed INTEGER;
                UPDATE thread_decisions SET placed=coalesce((SELECT max(m.id) FROM messages m WHERE m.thread=thread_decisions.thread AND m.request=thread_decisions.root),(SELECT max(m.id) FROM messages m WHERE m.thread=thread_decisions.thread),0);").map_err(error)?;
        }
        tx.commit().map_err(error)?;
    }
    db.execute_batch("CREATE TRIGGER IF NOT EXISTS decision_placed AFTER INSERT ON thread_decisions WHEN new.placed IS NULL
        BEGIN UPDATE thread_decisions SET placed=coalesce((SELECT max(id) FROM messages),0) WHERE id=new.id; END;").map_err(error)
}

pub(crate) fn relay(db: &Connection) -> Result<()> {
    db.execute_batch(RELAY).map_err(error)?;
    add_column(
        db,
        "conversation_mail",
        "closed",
        "ALTER TABLE conversation_mail ADD COLUMN closed INTEGER NOT NULL DEFAULT 0",
    )
}

pub(crate) fn tasks(db: &Connection) -> Result<()> {
    db.execute_batch(TASKS).map_err(error)?;
    add_column(
        db,
        "tasks",
        "interrupted",
        "ALTER TABLE tasks ADD COLUMN interrupted INTEGER NOT NULL DEFAULT 0",
    )?;
    db.execute_batch(TASK_TRIGGERS).map_err(error)
}

pub(crate) fn imported_folders(db: &mut Connection) -> Result<()> {
    let has = |db: &Connection| {
        db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='imported_project_folders')", [], |r| r.get::<_, bool>(0)).map_err(error)
    };
    if has(db)? {
        return Ok(());
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    if !has(&tx)? {
        tx.execute_batch("CREATE TABLE IF NOT EXISTS migration_ids(kind TEXT NOT NULL,source TEXT NOT NULL,target TEXT NOT NULL,digest BLOB NOT NULL,PRIMARY KEY(kind,source));
          CREATE TABLE imported_project_folders(project TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE, approved INTEGER NOT NULL DEFAULT 0);
          INSERT INTO imported_project_folders(project) SELECT DISTINCT s.id FROM migration_ids m JOIN spaces s ON m.target=s.id WHERE m.kind='project' AND s.kind='project';
          UPDATE spaces SET connected=0 WHERE id IN (SELECT project FROM imported_project_folders);").map_err(error)?;
    }
    tx.commit().map_err(error)
}

pub(crate) fn detail_versions(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS detail_versions(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE, controls INTEGER NOT NULL DEFAULT 0, reset INTEGER NOT NULL DEFAULT 0);").map_err(error)?;
    db.execute_batch("CREATE TRIGGER IF NOT EXISTS detail_message_edit
        AFTER UPDATE OF body,role,request ON messages
        WHEN new.edit_version=old.edit_version AND (new.body IS NOT old.body OR new.role IS NOT old.role OR new.request IS NOT old.request)
        BEGIN UPDATE messages SET edit_version=1+(SELECT max(edit_version) FROM messages WHERE thread=new.thread) WHERE id=new.id; END;").map_err(error)?;
    for action in ["INSERT", "UPDATE OF state,answer"] {
        let name = action
            .split_whitespace()
            .next()
            .unwrap_or(action)
            .to_lowercase();
        db.execute_batch(&format!("CREATE TRIGGER IF NOT EXISTS detail_thread_decisions_{name} AFTER {action} ON thread_decisions
            BEGIN INSERT INTO detail_versions(thread,controls) SELECT id,1 FROM threads WHERE id IN(new.thread,
                (SELECT parent FROM tasks WHERE child=new.thread),
                (SELECT p.parent FROM tasks p WHERE p.child=(SELECT parent FROM tasks WHERE child=new.thread)))
            ON CONFLICT(thread) DO UPDATE SET controls=controls+1; END;"))
        .map_err(error)?;
    }
    for (table, column, actions) in [
        ("conversation_context", "controls", "insert update delete"),
        ("followups", "controls", "insert update delete"),
        ("run_activities", "controls", "insert update delete"),
        ("messages", "reset", "delete"),
        ("message_attachments", "reset", "insert update delete"),
    ] {
        for action in actions.split_whitespace() {
            let row = if action == "delete" { "old" } else { "new" };
            let key = if table == "message_attachments" {
                format!("(SELECT thread FROM messages WHERE id={row}.message)")
            } else {
                format!("{row}.thread")
            };
            db.execute_batch(&format!(
                "CREATE TRIGGER IF NOT EXISTS detail_{table}_{action} AFTER {action} ON {table}
            WHEN EXISTS(SELECT 1 FROM threads WHERE id={key})
            BEGIN INSERT INTO detail_versions(thread,{column}) VALUES({key},1)
            ON CONFLICT(thread) DO UPDATE SET {column}={column}+1; END;"
            ))
            .map_err(error)?;
        }
    }
    Ok(())
}

pub(crate) fn bot_profiles(db: &rusqlite::Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS bot_profile_revisions(
        bot TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,revision INTEGER NOT NULL);
        CREATE TRIGGER IF NOT EXISTS bot_memory_revision AFTER UPDATE OF memory ON spaces
        WHEN new.kind='bot' AND new.memory!=old.memory BEGIN
          INSERT INTO bot_profile_revisions VALUES(new.id,1)
            ON CONFLICT(bot) DO UPDATE SET revision=revision+1;
        END;
        CREATE TABLE IF NOT EXISTS soul_change_notice(
          id INTEGER PRIMARY KEY,bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          org TEXT NOT NULL,before_rev INTEGER NOT NULL,after_rev INTEGER NOT NULL,
          diff_summary TEXT NOT NULL,acknowledged INTEGER NOT NULL DEFAULT 0,
          message INTEGER NOT NULL,UNIQUE(bot,after_rev))",
    )
    .map_err(error)
}

pub(crate) fn add_message_columns(db: &Connection) -> Result<()> {
    for (name, statement) in [
        ("request", "ALTER TABLE messages ADD COLUMN request TEXT"),
        ("run", "ALTER TABLE messages ADD COLUMN run TEXT"),
        (
            "internal",
            "ALTER TABLE messages ADD COLUMN internal INTEGER NOT NULL DEFAULT 0",
        ),
    ] {
        add_column(db, "messages", name, statement)?;
    }
    Ok(())
}

fn add_column(db: &Connection, table: &str, name: &str, statement: &str) -> Result<()> {
    let exists = |db: &Connection| {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?) WHERE name=?)",
            [table, name],
            |r| r.get::<_, bool>(0),
        )
        .map_err(error)
    };
    if exists(db)? {
        return Ok(());
    }
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
        .map_err(error)?;
    if !exists(&tx)? {
        tx.execute_batch(statement).map_err(error)?;
    }
    tx.commit().map_err(error)
}

pub(crate) fn migrate_memories(db: &Connection) -> Result<()> {
    let had_fts: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='memories_fts')",
            [],
            |r| r.get(0),
        )
        .map_err(error)?;
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
        .map_err(error)?;
    for (name, ddl) in [
        (
            "org",
            "ALTER TABLE memories ADD COLUMN org TEXT NOT NULL DEFAULT ''",
        ),
        (
            "scope_kind",
            "ALTER TABLE memories ADD COLUMN scope_kind TEXT NOT NULL DEFAULT 'project'",
        ),
        (
            "namespace",
            "ALTER TABLE memories ADD COLUMN namespace TEXT NOT NULL DEFAULT 'fact'",
        ),
        (
            "certainty",
            "ALTER TABLE memories ADD COLUMN certainty TEXT NOT NULL DEFAULT 'fact'",
        ),
        (
            "source_ref",
            "ALTER TABLE memories ADD COLUMN source_ref TEXT NOT NULL DEFAULT ''",
        ),
        (
            "excerpt",
            "ALTER TABLE memories ADD COLUMN excerpt TEXT NOT NULL DEFAULT ''",
        ),
        (
            "archived",
            "ALTER TABLE memories ADD COLUMN archived INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "revision",
            "ALTER TABLE memories ADD COLUMN revision INTEGER NOT NULL DEFAULT 1",
        ),
    ] {
        let present: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info('memories') WHERE name=?)",
                [name],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !present {
            tx.execute_batch(ddl).map_err(error)?;
        }
    }
    tx.execute_batch(
        "UPDATE memories SET org=coalesce((SELECT s.org FROM spaces s WHERE s.id=memories.space),'') WHERE org='';
        UPDATE memories SET scope_kind=coalesce((SELECT CASE WHEN s.kind='project' THEN 'project' WHEN s.kind='today' THEN 'personal' ELSE 'org' END FROM spaces s WHERE s.id=memories.space),'project') WHERE scope_kind='project' AND space IN (SELECT id FROM spaces WHERE kind!='project');
        UPDATE memories SET excerpt=substr(body,1,120) WHERE excerpt='' AND body!='';
        CREATE INDEX IF NOT EXISTS memories_by_org_scope ON memories(org,scope_kind,archived,id);
        CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(body,excerpt,content='memories',content_rowid='id',tokenize='unicode61');
        CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
            INSERT INTO memories_fts(rowid,body,excerpt) VALUES(new.id,new.body,new.excerpt);
        END;
        CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
            INSERT INTO memories_fts(memories_fts,rowid,body,excerpt) VALUES('delete',old.id,old.body,old.excerpt);
        END;
        CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
            INSERT INTO memories_fts(memories_fts,rowid,body,excerpt) VALUES('delete',old.id,old.body,old.excerpt);
            INSERT INTO memories_fts(rowid,body,excerpt) VALUES(new.id,new.body,new.excerpt);
        END;",
    )
    .map_err(error)?;
    if !had_fts {
        tx.execute_batch("INSERT INTO memories_fts(memories_fts) VALUES('rebuild');")
            .map_err(error)?;
    }
    tx.commit().map_err(error)
}

pub(crate) fn add_thread_session_profile(db: &Connection) -> Result<()> {
    let sql =
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('thread_sessions') WHERE name='profile_id')";
    let present: bool = db.query_row(sql, [], |r| r.get(0)).map_err(error)?;
    if present {
        return Ok(());
    }
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
        .map_err(error)?;
    let present: bool = tx.query_row(sql, [], |r| r.get(0)).map_err(error)?;
    if !present {
        tx.execute_batch(
            "ALTER TABLE thread_sessions ADD COLUMN profile_id TEXT NOT NULL DEFAULT ''",
        )
        .map_err(error)?;
    }
    tx.commit().map_err(error)
}
