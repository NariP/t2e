CREATE TABLE bot_ask (
    bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    PRIMARY KEY(bot,kind)
) STRICT;

CREATE TABLE bot_auto (
    id TEXT PRIMARY KEY,
    origin TEXT UNIQUE NOT NULL,
    bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    parent TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    project TEXT NOT NULL REFERENCES spaces(id),
    kind TEXT NOT NULL,
    phase TEXT NOT NULL CHECK(phase IN ('design','review','build')),
    text TEXT NOT NULL,
    recommendation TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('ready','gated','stopped','blocked','running','waiting','done','uncertain')),
    target TEXT REFERENCES threads(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE bot_auto_risk (
    job TEXT PRIMARY KEY REFERENCES bot_auto(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    design INTEGER NOT NULL
) STRICT;

CREATE TABLE bot_config (
    bot TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,
    definition TEXT,
    revision INTEGER NOT NULL DEFAULT 0,
    position INTEGER,
    motion INTEGER NOT NULL DEFAULT 1,
    autonomous INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE bot_creation_requests (
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL,
    proposal INTEGER NOT NULL UNIQUE REFERENCES bot_proposals(id),
    PRIMARY KEY(thread,request)
) STRICT;

CREATE TABLE bot_daily_received (
    bot TEXT NOT NULL REFERENCES spaces(id),
    day TEXT NOT NULL,
    thread TEXT NOT NULL REFERENCES threads(id),
    PRIMARY KEY(bot,day)
) STRICT;

CREATE TABLE bot_design_reviews (
    design TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    review TEXT UNIQUE NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    active TEXT UNIQUE NOT NULL,
    round INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('checking','fixing','passed','decide','unclear'))
) STRICT;

CREATE TABLE bot_flow_jobs (
    request TEXT PRIMARY KEY,
    flow TEXT NOT NULL REFERENCES bot_flows(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE bot_flow_templates (
    id TEXT PRIMARY KEY,
    bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    draft TEXT NOT NULL
) STRICT;

CREATE TABLE bot_flows (
    id TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    body TEXT NOT NULL
) STRICT;

CREATE TABLE bot_handoffs (
    request TEXT PRIMARY KEY,
    source TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    bot TEXT NOT NULL REFERENCES spaces(id),
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL
) STRICT;

CREATE TABLE bot_log (
    id INTEGER PRIMARY KEY,
    bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    org TEXT NOT NULL,
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    date TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(bot,key)
) STRICT;

CREATE TABLE bot_memory_sections (
    bot TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,
    data TEXT NOT NULL CHECK(json_valid(data))
) STRICT;

CREATE TABLE bot_plans (
    id TEXT PRIMARY KEY,
    bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    body TEXT NOT NULL
) STRICT;

CREATE TABLE bot_profile_revisions (
    bot TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL
) STRICT;

CREATE TABLE bot_proposal_notes (
    proposal INTEGER PRIMARY KEY REFERENCES bot_proposals(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    messages TEXT NOT NULL
) STRICT;

CREATE TABLE bot_proposals (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    bot TEXT REFERENCES spaces(id),
    version INTEGER NOT NULL,
    definition TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','dismissed','approved'))
) STRICT;

CREATE TABLE bot_receipts (
    parent TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    child TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('waiting','done','failed','cancelled')),
    phase TEXT NOT NULL,
    body TEXT NOT NULL,
    due INTEGER,
    PRIMARY KEY(child,request,status)
) STRICT;

CREATE TABLE bot_renderer_settings (
    bot TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,
    meta TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(meta)),
    paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)),
    watch_synced INTEGER NOT NULL DEFAULT 0 CHECK(watch_synced IN (0,1))
) STRICT;

CREATE TABLE bot_report (
    bot TEXT PRIMARY KEY REFERENCES spaces(id),
    hm TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    language TEXT NOT NULL,
    last_day TEXT,
    tz TEXT
) STRICT;

CREATE TABLE bot_report_batches (
    request TEXT PRIMARY KEY REFERENCES bot_auto(id) ON DELETE CASCADE,
    items TEXT NOT NULL,
    message INTEGER UNIQUE REFERENCES messages(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE bot_report_summaries (
    message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    bot TEXT NOT NULL,
    name TEXT NOT NULL,
    language TEXT NOT NULL,
    packet TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done','listed'))
) STRICT;

CREATE TABLE improvement_proposals (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    pattern TEXT NOT NULL,
    target TEXT NOT NULL,
    patch TEXT NOT NULL,
    reason TEXT NOT NULL,
    UNIQUE(org,space,pattern,target)
) STRICT;

CREATE TABLE improvement_verifications (
    id INTEGER PRIMARY KEY,
    proposal INTEGER NOT NULL REFERENCES improvement_proposals(id) ON DELETE CASCADE,
    metrics TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

CREATE TABLE journal (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('todo','journal','memo')),
    org TEXT NOT NULL,
    project TEXT REFERENCES spaces(id),
    day TEXT NOT NULL,
    tag TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    source INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    evidence TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE TABLE journal_record_keys (
    key TEXT PRIMARY KEY,
    entry INTEGER NOT NULL UNIQUE REFERENCES journal(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE prompt_observations (
    message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    org TEXT NOT NULL,
    space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    pattern TEXT NOT NULL,
    correction INTEGER NOT NULL
) STRICT;

CREATE TABLE proposal_activity (
    message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    at INTEGER NOT NULL
) STRICT;

CREATE TABLE proposal_card (
    thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    proposal INTEGER NOT NULL REFERENCES today_proposals(id) ON DELETE CASCADE,
    message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE proposal_data (
    id INTEGER PRIMARY KEY REFERENCES today_proposals(id) ON DELETE CASCADE,
    org TEXT NOT NULL,
    kind TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    spaces TEXT NOT NULL,
    action_names TEXT NOT NULL,
    UNIQUE(org,kind,fingerprint)
) STRICT;

CREATE TABLE proposal_details (
    id INTEGER PRIMARY KEY REFERENCES today_proposals(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    details TEXT NOT NULL
) STRICT;

CREATE TABLE proposal_judgments (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    outcome TEXT NOT NULL,
    record TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

CREATE TABLE proposal_scan (
    org TEXT PRIMARY KEY,
    day TEXT NOT NULL
) STRICT;

CREATE TABLE proposal_tool (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    connector TEXT NOT NULL,
    action TEXT NOT NULL,
    at INTEGER NOT NULL
) STRICT;

CREATE TABLE soul_change_notice (
    id INTEGER PRIMARY KEY,
    bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    org TEXT NOT NULL,
    before_rev INTEGER NOT NULL,
    after_rev INTEGER NOT NULL,
    diff_summary TEXT NOT NULL,
    acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1)),
    message INTEGER NOT NULL,
    UNIQUE(bot,after_rev)
) STRICT;

CREATE TABLE today_dialogues (
    request TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('started','done','failed'))
) STRICT;

CREATE TABLE today_message_times (
    message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

CREATE TABLE today_proposals (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    title TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','saved','dismissed'))
) STRICT;
