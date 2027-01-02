CREATE TABLE async_results (
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    target TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    handled INTEGER NOT NULL DEFAULT 0 CHECK(handled IN (0,1)),
    followup INTEGER UNIQUE REFERENCES followups(id) ON DELETE SET NULL,
    lease INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(thread,kind,target)
) STRICT;

CREATE TABLE background_commands (
    id TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    recipe TEXT NOT NULL,
    script TEXT NOT NULL,
    cwd TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','starting','running','cancelled','complete','failed','interrupted')),
    pid INTEGER,
    started INTEGER,
    output TEXT NOT NULL DEFAULT '',
    code INTEGER
) STRICT;

CREATE TABLE creative_jobs (
    id TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    org TEXT NOT NULL,
    input TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('draft','queued','submitting','saving','polling','done','failed','blocked','uncertain','cancelled')),
    due INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    remote TEXT NOT NULL DEFAULT '',
    outputs TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(outputs)),
    error TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE creative_outputs (
    job TEXT NOT NULL,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    digest TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY(job,digest,name)
) STRICT;

CREATE TABLE creative_seen (
    job TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK(state IN ('failed','uncertain','blocked'))
) STRICT;

CREATE TABLE deliveries (
    request TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('submitted','uncertain','done','failed'))
) STRICT;

CREATE TABLE followups (
    id INTEGER PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    options TEXT NOT NULL,
    rank INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','sending','running','held','failed','awaiting_start')),
    request TEXT NOT NULL DEFAULT(lower(hex(randomblob(16)))),
    error TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE TABLE open_threads (
    org_id TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
    snooze_until INTEGER,
    PRIMARY KEY(org_id,source_ref)
) STRICT;

CREATE TABLE restart_resume_links (
    target TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    root TEXT NOT NULL
) STRICT;

CREATE TABLE routine_runs (
    id TEXT PRIMARY KEY,
    routine TEXT NOT NULL REFERENCES routines(id),
    cause TEXT NOT NULL,
    due INTEGER NOT NULL,
    thread TEXT REFERENCES threads(id) ON DELETE SET NULL,
    status TEXT NOT NULL CHECK(status IN ('ready','cancelled','rejected','skipped','submitted','waiting','succeeded','failed','uncertain','skipped_precheck')),
    detail TEXT,
    UNIQUE(routine,cause)
) STRICT;

CREATE TABLE routines (
    id TEXT PRIMARY KEY,
    org TEXT NOT NULL,
    definition TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    next_at INTEGER,
    parent TEXT REFERENCES routines(id) DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE TABLE run_activities (
    id INTEGER PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL,
    text TEXT NOT NULL,
    detail TEXT NOT NULL,
    at INTEGER NOT NULL
) STRICT;

CREATE TABLE run_jobs (
    id TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    record TEXT NOT NULL CHECK(json_valid(record)),
    started INTEGER NOT NULL DEFAULT 0,
    short_count INTEGER NOT NULL DEFAULT 0,
    short_seconds INTEGER NOT NULL DEFAULT 0,
    subject TEXT,
    deadline INTEGER,
    result TEXT,
    state TEXT GENERATED ALWAYS AS(json_extract(record,'$.state')) VIRTUAL CHECK(state IN ('queued','running','waiting','succeeded','failed','uncertain','cancelled')),
    next_at INTEGER GENERATED ALWAYS AS(json_extract(record,'$.nextAt')) VIRTUAL,
    lease_until INTEGER GENERATED ALWAYS AS(json_extract(record,'$.leaseUntil')) VIRTUAL
) STRICT;

CREATE TABLE run_lessons (
    org TEXT NOT NULL,
    space TEXT NOT NULL,
    key TEXT NOT NULL,
    method TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('completed','failed','fallback','partial','incomplete','needs_input')),
    detail TEXT NOT NULL,
    duration_secs INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(org, space, key)
) STRICT;

CREATE TABLE run_models (
    run TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    model TEXT NOT NULL
) STRICT;

CREATE TABLE run_origins (
    job TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK(state IN ('queued','running','waiting','succeeded','failed','uncertain','cancelled')),
    at INTEGER NOT NULL
) STRICT;

CREATE TABLE run_outcomes (
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(thread,request)
) STRICT;

CREATE TABLE run_policy (
    id INTEGER PRIMARY KEY CHECK(id=1),
    stall INTEGER NOT NULL
) STRICT;

CREATE TABLE runner_scratch (
    thread TEXT PRIMARY KEY,
    due INTEGER NOT NULL
) STRICT;

CREATE TABLE runner_switch_attempts (
    root TEXT NOT NULL,
    runner TEXT NOT NULL,
    PRIMARY KEY(root, runner)
) STRICT;

CREATE TABLE runner_switches (
    source TEXT PRIMARY KEY,
    target TEXT NOT NULL UNIQUE,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    root TEXT NOT NULL
) STRICT;

CREATE TABLE task_continuations (
    request TEXT PRIMARY KEY,
    child TEXT NOT NULL REFERENCES tasks(child) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    delivery TEXT UNIQUE NOT NULL
) STRICT;

CREATE TABLE task_envelopes (
    child TEXT PRIMARY KEY REFERENCES tasks(child) ON DELETE CASCADE,
    grants TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(grants)),
    refs TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(refs)),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TABLE tasks (
    request TEXT PRIMARY KEY,
    parent TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    child TEXT UNIQUE NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','uncertain','failed','cancelled','done','archived')),
    finished INTEGER,
    interrupted INTEGER NOT NULL DEFAULT 0 CHECK(interrupted IN (0,1))
) STRICT;

CREATE TABLE tickets (
    ticket TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    org TEXT NOT NULL,
    space TEXT NOT NULL,
    project INTEGER NOT NULL,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    card TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','expired','failed','running','done','cancelled')),
    message TEXT,
    error TEXT,
    result TEXT,
    boot TEXT,
    expires INTEGER NOT NULL,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE tool_approvals (
    token TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    tool TEXT NOT NULL DEFAULT '',
    call TEXT NOT NULL,
    ticket TEXT,
    expires INTEGER NOT NULL
) STRICT;

CREATE TABLE wait_group_items (
    job TEXT NOT NULL REFERENCES run_jobs(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    target TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done','failed')),
    outcome TEXT,
    PRIMARY KEY(job,idx)
) STRICT;

CREATE TABLE wait_resumes (
    job TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,
    options TEXT NOT NULL,
    followup INTEGER UNIQUE,
    lease INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE wait_roots (
    job TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,
    root TEXT NOT NULL
) STRICT;

CREATE TABLE workflow_runs (
    id TEXT PRIMARY KEY,
    artifact TEXT NOT NULL,
    org TEXT NOT NULL,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('running','check','ask','approval','failed','uncertain','stopped','done')),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
