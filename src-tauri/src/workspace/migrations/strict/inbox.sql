CREATE TABLE client_requests (
    id TEXT PRIMARY KEY,
    org TEXT NOT NULL,
    device TEXT NOT NULL,
    thread TEXT,
    prompt TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','accepted','answered')),
    response TEXT,
    expires INTEGER NOT NULL
) STRICT;

CREATE TABLE inbox_analysis (
    notice INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    due INTEGER NOT NULL DEFAULT 0,
    result TEXT
) STRICT;

CREATE TABLE inbox_background (
    org TEXT PRIMARY KEY
) STRICT;

CREATE TABLE inbox_calendar_runs (
    source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    ok INTEGER NOT NULL
) STRICT;

CREATE TABLE inbox_calendar_snapshot (
    notice INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    starts INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE inbox_error_members (
    source TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,
    peer TEXT NOT NULL,
    message INTEGER NOT NULL,
    group_id TEXT NOT NULL,
    PRIMARY KEY(source,peer,message)
) STRICT;

CREATE TABLE inbox_handoffs (
    bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    notice INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
    thread TEXT REFERENCES threads(id) ON DELETE SET NULL,
    PRIMARY KEY(bot,notice)
) STRICT;

CREATE TABLE inbox_poll (
    source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE,
    attempted INTEGER NOT NULL,
    next_attempt INTEGER NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE inbox_replies (
    ticket TEXT PRIMARY KEY,
    notice INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    phase TEXT NOT NULL CHECK(phase IN ('draft','attempted','sent','unconfirmed')),
    source_config TEXT NOT NULL,
    reviewed_target TEXT NOT NULL,
    UNIQUE(notice,body)
) STRICT;

CREATE TABLE inbox_rules (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    field TEXT NOT NULL,
    term TEXT NOT NULL,
    label TEXT NOT NULL,
    UNIQUE(org,field,term)
) STRICT;

CREATE TABLE inbox_sources (
    id TEXT PRIMARY KEY,
    org TEXT NOT NULL,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)),
    partial INTEGER NOT NULL DEFAULT 0 CHECK(partial IN (0,1))
) STRICT;

CREATE TABLE inbox_todo_sources (
    todo INTEGER PRIMARY KEY REFERENCES journal(id) ON DELETE CASCADE,
    source_ref TEXT NOT NULL,
    place TEXT NOT NULL,
    sender TEXT NOT NULL,
    at INTEGER
) STRICT;

CREATE TABLE inbox_watch_claims (
    bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    notice INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
    token TEXT NOT NULL,
    due INTEGER NOT NULL,
    attempts INTEGER NOT NULL,
    PRIMARY KEY(bot,notice)
) STRICT;

CREATE TABLE inbox_watches (
    id INTEGER PRIMARY KEY,
    bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    source TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,
    sender TEXT NOT NULL,
    subject TEXT NOT NULL,
    priority INTEGER NOT NULL,
    since INTEGER NOT NULL,
    UNIQUE(bot,source,sender,subject)
) STRICT;

CREATE TABLE notices (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,
    external TEXT NOT NULL,
    sender TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    place TEXT NOT NULL,
    reply_target TEXT NOT NULL,
    attention INTEGER NOT NULL,
    important INTEGER NOT NULL CHECK(important IN (0,1)),
    unread INTEGER NOT NULL DEFAULT 1 CHECK(unread IN (0,1)),
    level INTEGER,
    reacted INTEGER,
    todo INTEGER REFERENCES journal(id) ON DELETE SET NULL,
    at INTEGER,
    url TEXT,
    archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
    UNIQUE(source,external)
) STRICT;

CREATE TABLE relay_notices (
    message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    delivered INTEGER NOT NULL DEFAULT 0 CHECK(delivered IN (0,1))
) STRICT;

CREATE TABLE remote_codes (
    digest TEXT PRIMARY KEY,
    org TEXT NOT NULL CHECK(json_valid(org)),
    writable INTEGER NOT NULL CHECK(writable IN (0,1)),
    expires INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE remote_devices (
    id TEXT PRIMARY KEY,
    digest TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    org TEXT NOT NULL CHECK(json_valid(org)),
    writable INTEGER NOT NULL CHECK(writable IN (0,1)),
    expires INTEGER NOT NULL
) STRICT;

CREATE TABLE remote_preference (
    id INTEGER PRIMARY KEY CHECK(id=1),
    restore INTEGER NOT NULL,
    error TEXT,
    local_port INTEGER,
    external_port INTEGER
) STRICT;
