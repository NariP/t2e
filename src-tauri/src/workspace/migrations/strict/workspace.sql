CREATE TABLE addon_drafts (
    id TEXT PRIMARY KEY,
    thread TEXT NOT NULL,
    org TEXT NOT NULL,
    project TEXT,
    bundle TEXT NOT NULL,
    base TEXT,
    base_revision INTEGER,
    base_name TEXT,
    state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','discarded','saved')),
    artifact TEXT,
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

CREATE TABLE chat_previews (
    id TEXT PRIMARY KEY,
    org TEXT NOT NULL,
    project TEXT,
    source TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    bytes INTEGER NOT NULL DEFAULT 0,
    content TEXT,
    url TEXT,
    expires INTEGER,
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

CREATE TABLE connector_draft_targets (
    draft TEXT PRIMARY KEY,
    connector TEXT NOT NULL,
    revision INTEGER NOT NULL
) STRICT;

CREATE TABLE connector_drafts (
    id TEXT PRIMARY KEY,
    thread TEXT NOT NULL,
    org TEXT NOT NULL,
    project TEXT,
    bundle TEXT NOT NULL,
    template TEXT,
    region TEXT,
    hint TEXT,
    state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','discarded','registered')),
    artifact TEXT,
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

CREATE TABLE imported_project_folders (
    project TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,
    approved INTEGER NOT NULL DEFAULT 0 CHECK(approved IN (0,1))
) STRICT;

CREATE TABLE migration_ids (
    kind TEXT NOT NULL,
    source TEXT NOT NULL,
    target TEXT NOT NULL,
    digest BLOB NOT NULL,
    PRIMARY KEY(kind,source)
) STRICT, WITHOUT ROWID;

CREATE TABLE project_creations (
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL,
    project TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    PRIMARY KEY(thread,request)
) STRICT;

CREATE TABLE project_folder_cards (
    token TEXT PRIMARY KEY REFERENCES tool_approvals(token) ON DELETE CASCADE,
    decision TEXT NOT NULL UNIQUE,
    target TEXT NOT NULL,
    move_files INTEGER NOT NULL DEFAULT 0,
    stamp TEXT
) STRICT;

CREATE TABLE project_parents (
    org TEXT PRIMARY KEY,
    path TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE project_transfers (
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    entry TEXT NOT NULL,
    project TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    PRIMARY KEY(thread,entry)
) STRICT;

CREATE TABLE project_worktrees (
    thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK(state IN ('active','source','removing'))
) STRICT;

CREATE TABLE renderer_connectors (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL
) STRICT;

CREATE TABLE renderer_feedback (
    message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    body TEXT NOT NULL
) STRICT;

CREATE TABLE renderer_journal (
    entry INTEGER PRIMARY KEY REFERENCES journal(id) ON DELETE CASCADE,
    public_id TEXT UNIQUE NOT NULL,
    metadata TEXT NOT NULL
) STRICT;

CREATE TABLE renderer_queue_submissions (
    request TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    row_id INTEGER NOT NULL
) STRICT;

CREATE TABLE renderer_records (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
) STRICT;

CREATE TABLE renderer_submissions (
    request TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE scripts (
    id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))),
    org TEXT NOT NULL,
    scope TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    inputs TEXT NOT NULL,
    steps TEXT NOT NULL,
    version INTEGER NOT NULL,
    runs INTEGER NOT NULL DEFAULT 0,
    failures INTEGER NOT NULL DEFAULT 0,
    avg_ms INTEGER NOT NULL DEFAULT 0,
    last_at INTEGER,
    UNIQUE(org,scope,name)
) STRICT;

CREATE TABLE spaces (
    id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))),
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    org TEXT NOT NULL,
    path TEXT UNIQUE,
    connected INTEGER NOT NULL DEFAULT 1 CHECK(connected IN (0,1)),
    memory TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE TABLE storage_reviews (
    ticket TEXT PRIMARY KEY,
    thread TEXT NOT NULL,
    selected TEXT NOT NULL,
    items TEXT NOT NULL,
    expires INTEGER NOT NULL
) STRICT;

CREATE TABLE swarm_boards (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    repo_root TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    project_id TEXT NOT NULL DEFAULT '',
    lead_thread TEXT REFERENCES threads(id) ON DELETE SET NULL,
    lead_bot TEXT,
    staging_branch TEXT,
    staging_path TEXT,
    state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','done')),
    max_concurrent INTEGER NOT NULL DEFAULT 3,
    max_depth INTEGER NOT NULL DEFAULT 2,
    summary TEXT,
    updated_at INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE swarm_members (
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    handle TEXT NOT NULL,
    thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
    role TEXT NOT NULL DEFAULT 'worker',
    bot_id TEXT,
    depth INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL DEFAULT 'idle' CHECK(state IN ('idle','active','running','stopped','interrupted','failed')),
    worktree_branch TEXT,
    worktree_path TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, handle)
) STRICT;

CREATE TABLE swarm_message_acks (
    board_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    mention_handle TEXT NOT NULL,
    acked_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, message_id, mention_handle)
) STRICT;

CREATE TABLE swarm_messages (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    mentions_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(mentions_json)),
    artifacts_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(artifacts_json)),
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE swarm_tasks (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('open','claimed','done')),
    claimed_by TEXT,
    lease_until INTEGER,
    summary TEXT,
    artifacts_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(artifacts_json)),
    updated_at INTEGER NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    depends_on_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(depends_on_json)),
    branch TEXT
) STRICT;

CREATE TABLE worker_hosts (
    id TEXT PRIMARY KEY,
    org TEXT NOT NULL,
    name TEXT NOT NULL,
    alias TEXT NOT NULL,
    capabilities TEXT NOT NULL,
    connector_id TEXT,
    account_id TEXT,
    disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
    UNIQUE(org,alias)
) STRICT;

CREATE TABLE worktree_locks (
    ticket INTEGER PRIMARY KEY,
    process TEXT NOT NULL,
    root BLOB NOT NULL,
    owner_thread TEXT NOT NULL,
    command TEXT NOT NULL,
    acquired_at INTEGER
) STRICT;
