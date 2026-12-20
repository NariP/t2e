CREATE TABLE automatic_prune (
    id INTEGER PRIMARY KEY CHECK(id=1),
    day INTEGER NOT NULL
) STRICT;

CREATE TABLE automatic_run_records (
    memory INTEGER PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
    origin TEXT NOT NULL CHECK(origin='automatic'),
    request TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE conversation_context (
    thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    used INTEGER,
    window INTEGER,
    cached INTEGER,
    input INTEGER
) STRICT;

CREATE TABLE conversation_mail (
    request TEXT PRIMARY KEY,
    source TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    target TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    instruction TEXT NOT NULL,
    queue_request TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','done','cancelled','failed')),
    closed_at INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE detail_versions (
    thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    controls INTEGER NOT NULL DEFAULT 0,
    reset INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE external_items (
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    source_key TEXT NOT NULL,
    message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    PRIMARY KEY(thread,source_key)
) STRICT;

CREATE TABLE external_logs (
    thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    project TEXT NOT NULL,
    runner TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    path TEXT NOT NULL,
    stamp TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    UNIQUE(runner,remote_id)
) STRICT;

CREATE TABLE feedback_log (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    record TEXT NOT NULL CHECK(json_valid(record))
) STRICT;

CREATE TABLE feedback_order (
    seq INTEGER PRIMARY KEY,
    message INTEGER UNIQUE NOT NULL REFERENCES renderer_feedback(message) ON DELETE CASCADE
) STRICT;

CREATE TABLE feedback_scan (
    id INTEGER PRIMARY KEY CHECK(id=1),
    day TEXT NOT NULL,
    calls INTEGER NOT NULL
) STRICT;

CREATE TABLE inferred_feedback (
    message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    reply INTEGER NOT NULL,
    positivity INTEGER NOT NULL CHECK(positivity BETWEEN 0 AND 100),
    correction INTEGER NOT NULL,
    source TEXT NOT NULL,
    methods TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(methods)),
    at INTEGER NOT NULL
) STRICT;

CREATE TABLE live_decisions (
    decision TEXT PRIMARY KEY REFERENCES thread_decisions(id) ON DELETE CASCADE,
    questions TEXT NOT NULL
) STRICT;

CREATE TABLE media_chunks (
    digest TEXT NOT NULL REFERENCES media_objects(digest) ON DELETE CASCADE,
    sequence INTEGER NOT NULL,
    data BLOB NOT NULL,
    PRIMARY KEY(digest,sequence)
) STRICT;

CREATE TABLE media_drafts (
    thread TEXT NOT NULL,
    digest TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY(thread,digest,name),
    FOREIGN KEY(thread,digest,name) REFERENCES media_links(thread,digest,name) ON DELETE CASCADE
) STRICT;

CREATE TABLE media_links (
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    digest TEXT NOT NULL REFERENCES media_objects(digest),
    name TEXT NOT NULL,
    PRIMARY KEY(thread,digest,name)
) STRICT;

CREATE TABLE media_objects (
    digest TEXT PRIMARY KEY,
    size INTEGER NOT NULL
) STRICT;

CREATE TABLE memories (
    id INTEGER PRIMARY KEY,
    space TEXT NOT NULL REFERENCES spaces(id),
    category TEXT NOT NULL CHECK(category IN ('note','run','decision','observation')),
    body TEXT NOT NULL,
    org TEXT NOT NULL DEFAULT '',
    scope_kind TEXT NOT NULL DEFAULT 'project',
    namespace TEXT NOT NULL DEFAULT 'fact',
    certainty TEXT NOT NULL DEFAULT 'fact',
    source_ref TEXT NOT NULL DEFAULT '',
    excerpt TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
    revision INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE TABLE memory_proposals (
    decision TEXT PRIMARY KEY REFERENCES thread_decisions(id) ON DELETE CASCADE,
    space TEXT NOT NULL REFERENCES spaces(id),
    category TEXT NOT NULL,
    body TEXT NOT NULL
) STRICT;

CREATE TABLE message_attachments (
    message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    digest TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY(message,digest,name)
) STRICT;

CREATE TABLE peer_reviews (
    request TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    selection TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    stage TEXT NOT NULL,
    first_reply TEXT NOT NULL DEFAULT '',
    first_reviewer TEXT NOT NULL DEFAULT 'claude',
    second_reviewer TEXT NOT NULL DEFAULT 'codex'
) STRICT;

CREATE TABLE permissions (
    thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK(mode IN ('ask','risky','allow'))
) STRICT;

CREATE TABLE runner_returns (
    thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    origin TEXT NOT NULL,
    profile TEXT NOT NULL,
    settings TEXT NOT NULL,
    target TEXT NOT NULL,
    reset INTEGER,
    since INTEGER NOT NULL
) STRICT;

CREATE TABLE saved_requests (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    text TEXT NOT NULL,
    runner TEXT NOT NULL,
    done INTEGER NOT NULL CHECK(done IN (0,1)),
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

CREATE TABLE thread_activity (
    thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    updated_at INTEGER
) STRICT;

CREATE TABLE thread_checkpoints (
    thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    through INTEGER NOT NULL,
    summary TEXT NOT NULL
) STRICT;

CREATE TABLE thread_context_sections (
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    runner TEXT NOT NULL,
    section TEXT NOT NULL,
    digest TEXT NOT NULL,
    PRIMARY KEY(thread,runner,section)
) STRICT;

CREATE TABLE thread_decisions (
    id TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    source TEXT NOT NULL UNIQUE,
    root TEXT NOT NULL,
    kind TEXT NOT NULL,
    prompt TEXT NOT NULL,
    choices TEXT NOT NULL,
    options TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','answered','denied','cancelled','expired','filled','changed')),
    answer TEXT NOT NULL DEFAULT '',
    resume TEXT UNIQUE,
    placed INTEGER
) STRICT;

CREATE TABLE thread_run_settings (
    thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL,
    settings TEXT NOT NULL
) STRICT;

CREATE TABLE thread_sessions (
    thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    runner TEXT NOT NULL,
    remote TEXT NOT NULL,
    profile_id TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE TABLE threads (
    id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))),
    space TEXT NOT NULL REFERENCES spaces(id),
    title TEXT NOT NULL,
    draft TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
    handoff INTEGER NOT NULL DEFAULT 0 CHECK(handoff IN (0,1)),
    compacted INTEGER NOT NULL DEFAULT 0 CHECK(compacted IN (0,1))
) STRICT;

CREATE TABLE weekly_memory_candidates (
    org_scope TEXT NOT NULL,
    project TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    scope_kind TEXT NOT NULL,
    kind TEXT NOT NULL,
    pattern TEXT NOT NULL,
    example TEXT NOT NULL,
    promoted_from_ids TEXT NOT NULL,
    PRIMARY KEY(org_scope,project,scope_kind,kind,pattern)
) STRICT;
