CREATE TABLE "addon_drafts" (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    org TEXT NOT NULL,
    project_id TEXT,
    bundle TEXT NOT NULL,
    base TEXT,
    base_revision INTEGER,
    base_name TEXT,
    state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','discarded','saved')),
    artifact TEXT,
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;
CREATE TABLE "async_results" (
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    target TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    handled INTEGER NOT NULL DEFAULT 0 CHECK(handled IN (0,1)),
    followup_id INTEGER UNIQUE REFERENCES followups(id) ON DELETE SET NULL,
    lease INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(thread_id,kind,target)
) STRICT;
CREATE TABLE "automatic_prune" (
    id INTEGER PRIMARY KEY CHECK(id=1),
    day INTEGER NOT NULL
) STRICT;
CREATE TABLE "automatic_run_records" (
    memory_id INTEGER PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
    origin TEXT NOT NULL CHECK(origin='automatic'),
    request TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE "background_commands" (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    recipe TEXT NOT NULL,
    script TEXT NOT NULL,
    cwd TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','starting','running','cancelled','complete','failed','interrupted')),
    pid INTEGER,
    started INTEGER,
    output TEXT NOT NULL DEFAULT '',
    code INTEGER
) STRICT;
CREATE TABLE "balance_sources" (
    org TEXT NOT NULL,
    service TEXT NOT NULL,
    config TEXT NOT NULL,
    PRIMARY KEY(org,service),
    FOREIGN KEY(org,service) REFERENCES today_balances(org,service) ON DELETE CASCADE
) STRICT;
CREATE TABLE "bot_ask" (
    bot_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    PRIMARY KEY(bot_id,kind)
) STRICT;
CREATE TABLE "bot_auto" (
    id TEXT PRIMARY KEY,
    origin TEXT UNIQUE NOT NULL,
    bot_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    parent_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES spaces(id),
    kind TEXT NOT NULL,
    phase TEXT NOT NULL CHECK(phase IN ('design','review','build')),
    text TEXT NOT NULL,
    recommendation TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('ready','gated','stopped','blocked','running','waiting','done','uncertain')),
    target_thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE "bot_auto_risk" (
    job_id TEXT PRIMARY KEY REFERENCES bot_auto(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    design INTEGER NOT NULL
, changes TEXT CHECK(changes IS NULL OR json_valid(changes))) STRICT;
CREATE TABLE "bot_config" (
    bot_id TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,
    definition TEXT,
    revision INTEGER NOT NULL DEFAULT 0,
    position INTEGER,
    motion INTEGER NOT NULL DEFAULT 1,
    autonomous INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE "bot_creation_requests" (
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL,
    proposal_id INTEGER NOT NULL UNIQUE REFERENCES bot_proposals(id),
    PRIMARY KEY(thread_id,request)
) STRICT;
CREATE TABLE "bot_daily_received" (
    bot_id TEXT NOT NULL REFERENCES spaces(id),
    day TEXT NOT NULL,
    thread_id TEXT NOT NULL REFERENCES threads(id),
    PRIMARY KEY(bot_id,day)
) STRICT;
CREATE TABLE "bot_design_reviews" (
    design_thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    review_thread_id TEXT UNIQUE NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    active TEXT UNIQUE NOT NULL,
    round INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('checking','fixing','passed','decide','unclear'))
) STRICT;
CREATE TABLE "bot_flow_jobs" (
    request TEXT PRIMARY KEY,
    flow_id TEXT NOT NULL REFERENCES bot_flows(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE "bot_flow_templates" (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    draft TEXT NOT NULL
) STRICT;
CREATE TABLE "bot_flows" (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    body TEXT NOT NULL
) STRICT;
CREATE TABLE "bot_handoffs" (
    request TEXT PRIMARY KEY,
    source_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL REFERENCES spaces(id),
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL
) STRICT;
CREATE TABLE "bot_log" (
    id INTEGER PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    org TEXT NOT NULL,
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    date TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(bot_id,key)
) STRICT;
CREATE TABLE "bot_memory_sections" (
    bot_id TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,
    data TEXT NOT NULL CHECK(json_valid(data))
) STRICT;
CREATE TABLE "bot_plans" (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    body TEXT NOT NULL
) STRICT;
CREATE TABLE "bot_profile_revisions" (
    bot_id TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL
) STRICT;
CREATE TABLE "bot_proposal_notes" (
    proposal_id INTEGER PRIMARY KEY REFERENCES bot_proposals(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    messages TEXT NOT NULL
) STRICT;
CREATE TABLE "bot_proposals" (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    bot_id TEXT REFERENCES spaces(id),
    version INTEGER NOT NULL,
    definition TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','dismissed','approved'))
) STRICT;
CREATE TABLE "bot_receipts" (
    parent_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    child_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('waiting','done','failed','cancelled')),
    phase TEXT NOT NULL,
    body TEXT NOT NULL,
    due INTEGER,
    PRIMARY KEY(child_thread_id,request,state)
) STRICT;
CREATE TABLE "bot_renderer_settings" (
    bot_id TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,
    meta TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(meta)),
    paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)),
    watch_synced INTEGER NOT NULL DEFAULT 0 CHECK(watch_synced IN (0,1))
) STRICT;
CREATE TABLE "bot_report" (
    bot_id TEXT PRIMARY KEY REFERENCES spaces(id),
    hm TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    language TEXT NOT NULL,
    last_day TEXT,
    tz TEXT
) STRICT;
CREATE TABLE "bot_report_batches" (
    request_id TEXT PRIMARY KEY REFERENCES bot_auto(id) ON DELETE CASCADE,
    items TEXT NOT NULL,
    message_id INTEGER UNIQUE REFERENCES messages(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE "bot_report_summaries" (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    bot TEXT NOT NULL,
    name TEXT NOT NULL,
    language TEXT NOT NULL,
    packet TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done','listed'))
) STRICT;
CREATE TABLE "chat_previews" (
    id TEXT PRIMARY KEY,
    org TEXT NOT NULL,
    project_id TEXT,
    source TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    bytes INTEGER NOT NULL DEFAULT 0,
    content TEXT,
    url TEXT,
    expires INTEGER,
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;
CREATE TABLE "client_requests" (
    id TEXT PRIMARY KEY,
    org TEXT NOT NULL,
    device TEXT NOT NULL,
    thread_id TEXT,
    prompt TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','accepted','answered')),
    response TEXT,
    expires INTEGER NOT NULL
) STRICT;
CREATE TABLE "connector_draft_targets" (
    draft TEXT PRIMARY KEY,
    connector TEXT NOT NULL,
    revision INTEGER NOT NULL
) STRICT;
CREATE TABLE "connector_drafts" (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    org TEXT NOT NULL,
    project_id TEXT,
    bundle TEXT NOT NULL,
    template TEXT,
    region TEXT,
    hint TEXT,
    state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','discarded','registered')),
    artifact TEXT,
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;
CREATE TABLE "conversation_context" (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    used INTEGER,
    window INTEGER,
    cached INTEGER,
    input INTEGER
) STRICT;
CREATE TABLE "conversation_mail" (
    request TEXT PRIMARY KEY,
    source_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    target_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    instruction TEXT NOT NULL,
    queue_request TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','done','cancelled','failed')),
    closed_at INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE "creative_jobs" (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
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
CREATE TABLE "creative_outputs" (
    job TEXT NOT NULL,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    digest TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY(job,digest,name)
) STRICT;
CREATE TABLE "creative_seen" (
    job TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK(state IN ('failed','uncertain','blocked'))
) STRICT;
CREATE TABLE "custom_provider_profiles" (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES custom_providers(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    vault_key_alias TEXT NOT NULL DEFAULT '',
    org TEXT,
    is_active INTEGER NOT NULL DEFAULT 0 CHECK(is_active IN (0,1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE "custom_providers" (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    kind TEXT NOT NULL,
    base_url TEXT NOT NULL,
    default_model TEXT NOT NULL,
    supports_tools INTEGER NOT NULL,
    supports_vision INTEGER NOT NULL,
    supports_code_mode INTEGER NOT NULL,
    is_local INTEGER NOT NULL CHECK(is_local IN (0,1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE "deliveries" (
    request TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('submitted','uncertain','done','failed'))
) STRICT;
CREATE TABLE "deployment_records" (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL CHECK(json_valid(value))
) STRICT;
CREATE TABLE "detail_versions" (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    controls INTEGER NOT NULL DEFAULT 0,
    reset INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE "external_items" (
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    source_key TEXT NOT NULL,
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    PRIMARY KEY(thread_id,source_key)
) STRICT;
CREATE TABLE "external_logs" (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL,
    runner TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    path TEXT NOT NULL,
    stamp TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    UNIQUE(runner,remote_id)
) STRICT;
CREATE TABLE "feedback_log" (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    record TEXT NOT NULL CHECK(json_valid(record))
) STRICT;
CREATE TABLE "feedback_order" (
    seq INTEGER PRIMARY KEY,
    message_id INTEGER UNIQUE NOT NULL REFERENCES renderer_feedback(message_id) ON DELETE CASCADE
) STRICT;
CREATE TABLE "feedback_scan" (
    id INTEGER PRIMARY KEY CHECK(id=1),
    day TEXT NOT NULL,
    calls INTEGER NOT NULL
) STRICT;
CREATE TABLE "followups" (
    id INTEGER PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    options TEXT NOT NULL,
    rank INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','sending','running','held','failed','awaiting_start')),
    request TEXT NOT NULL DEFAULT(lower(hex(randomblob(16)))),
    error TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE TABLE "improvement_proposals" (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    pattern TEXT NOT NULL,
    target TEXT NOT NULL,
    patch TEXT NOT NULL,
    reason TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'proposed' CHECK(state IN ('proposed','applied','dismissed','rolled_back')), applied_at INTEGER, applied_seq INTEGER, applied_runner TEXT, applied_skill TEXT,
    UNIQUE(org,space_id,pattern,target)
) STRICT;
CREATE TABLE "improvement_verifications" (
    id INTEGER PRIMARY KEY,
    proposal_id INTEGER NOT NULL REFERENCES improvement_proposals(id) ON DELETE CASCADE,
    metrics TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;
CREATE TABLE "inbox_analysis" (
    notice_id INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    due INTEGER NOT NULL DEFAULT 0,
    result TEXT
) STRICT;
CREATE TABLE "inbox_background" (
    org TEXT PRIMARY KEY
) STRICT;
CREATE TABLE "inbox_calendar_runs" (
    inbox_source_id TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    ok INTEGER NOT NULL
) STRICT;
CREATE TABLE "inbox_calendar_snapshot" (
    notice_id INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    starts INTEGER NOT NULL DEFAULT 0
, end_at INTEGER, all_day TEXT) STRICT;
CREATE TABLE "inbox_error_members" (
    inbox_source_id TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,
    peer TEXT NOT NULL,
    message INTEGER NOT NULL,
    group_id TEXT NOT NULL,
    PRIMARY KEY(inbox_source_id,peer,message)
) STRICT;
CREATE TABLE "inbox_handoffs" (
    bot_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    notice_id INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
    thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL, message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    PRIMARY KEY(bot_id,notice_id)
) STRICT;
CREATE TABLE "inbox_poll" (
    inbox_source_id TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE,
    attempted INTEGER NOT NULL,
    next_attempt INTEGER NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE "inbox_replies" (
    ticket TEXT PRIMARY KEY,
    notice_id INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    phase TEXT NOT NULL CHECK(phase IN ('draft','attempted','sent','unconfirmed')),
    source_config TEXT NOT NULL,
    reviewed_target TEXT NOT NULL,
    UNIQUE(notice_id,body)
) STRICT;
CREATE TABLE "inbox_rules" (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    field TEXT NOT NULL,
    term TEXT NOT NULL,
    label TEXT NOT NULL,
    UNIQUE(org,field,term)
) STRICT;
CREATE TABLE "inbox_sources" (
    id TEXT PRIMARY KEY,
    org TEXT NOT NULL,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)),
    partial INTEGER NOT NULL DEFAULT 0 CHECK(partial IN (0,1))
) STRICT;
CREATE TABLE "inbox_todo_sources" (
    todo_id INTEGER PRIMARY KEY REFERENCES journal(id) ON DELETE CASCADE,
    source_ref TEXT NOT NULL,
    place TEXT NOT NULL,
    sender TEXT NOT NULL,
    at INTEGER
) STRICT;
CREATE TABLE "inbox_watch_claims" (
    bot_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    notice_id INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
    token TEXT NOT NULL,
    due INTEGER NOT NULL,
    attempts INTEGER NOT NULL,
    PRIMARY KEY(bot_id,notice_id)
) STRICT;
CREATE TABLE "inbox_watches" (
    id INTEGER PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    inbox_source_id TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,
    sender TEXT NOT NULL,
    subject TEXT NOT NULL,
    priority INTEGER NOT NULL,
    since INTEGER NOT NULL,
    UNIQUE(bot_id,inbox_source_id,sender,subject)
) STRICT;
CREATE TABLE "inferred_feedback" (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    reply INTEGER NOT NULL,
    positivity INTEGER NOT NULL CHECK(positivity BETWEEN 0 AND 100),
    correction INTEGER NOT NULL,
    source TEXT NOT NULL,
    methods TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(methods)),
    at INTEGER NOT NULL
) STRICT;
CREATE TABLE "journal" (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('todo','journal','memo')),
    org TEXT NOT NULL,
    project_id TEXT REFERENCES spaces(id),
    day TEXT NOT NULL,
    tag TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    source_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    evidence TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE TABLE "journal_record_keys" (
    key TEXT PRIMARY KEY,
    entry_id INTEGER NOT NULL UNIQUE REFERENCES journal(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE "live_decisions" (
    decision_id TEXT PRIMARY KEY REFERENCES thread_decisions(id) ON DELETE CASCADE,
    questions TEXT NOT NULL
) STRICT;
CREATE TABLE "media_drafts" (
    thread_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY(thread_id,digest,name),
    FOREIGN KEY(thread_id,digest,name) REFERENCES media_links(thread_id,digest,name) ON DELETE CASCADE
) STRICT;
CREATE TABLE "media_links" (
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        digest TEXT NOT NULL,
        name TEXT NOT NULL,
        PRIMARY KEY(thread_id,digest,name)
    ) STRICT;
CREATE TABLE "memories" (
    id INTEGER PRIMARY KEY,
    space_id TEXT NOT NULL REFERENCES spaces(id),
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
CREATE VIRTUAL TABLE memories_fts USING fts5(body,excerpt,content='memories',content_rowid='id',tokenize='trigram');
CREATE TABLE "memory_proposals" (
    decision_id TEXT PRIMARY KEY REFERENCES thread_decisions(id) ON DELETE CASCADE,
    space_id TEXT NOT NULL REFERENCES spaces(id),
    category TEXT NOT NULL,
    body TEXT NOT NULL
) STRICT;
CREATE TABLE "message_attachments" (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    digest TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY(message_id,digest,name)
) STRICT;
CREATE TABLE "messages" (id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          role TEXT NOT NULL, body TEXT NOT NULL, rating TEXT NOT NULL DEFAULT '',
          feedback TEXT NOT NULL DEFAULT '', edit_version INTEGER NOT NULL DEFAULT 0,
          request TEXT, run TEXT, internal INTEGER NOT NULL DEFAULT 0 CHECK(internal IN (0,1)),
          inbox_alert INTEGER NOT NULL DEFAULT 0 CHECK(inbox_alert IN (0,1)),
          created_at INTEGER DEFAULT (unixepoch())) STRICT;
CREATE VIRTUAL TABLE messages_fts USING fts5(body,content='messages',content_rowid='id',tokenize='trigram');
CREATE TABLE "migration_ids" (
    kind TEXT NOT NULL,
    source TEXT NOT NULL,
    target TEXT NOT NULL,
    digest BLOB NOT NULL,
    PRIMARY KEY(kind,source)
) STRICT, WITHOUT ROWID;
CREATE TABLE "notices" (
    id INTEGER PRIMARY KEY,
    inbox_source_id TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,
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
    todo_id INTEGER REFERENCES journal(id) ON DELETE SET NULL,
    at INTEGER,
    url TEXT,
    archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
    UNIQUE(inbox_source_id,external)
) STRICT;
CREATE TABLE "open_threads" (
    org TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','resolved')),
    snooze_until INTEGER,
    PRIMARY KEY(org,source_ref)
) STRICT;
CREATE TABLE overlay_shortcuts (
    request TEXT PRIMARY KEY,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    uses INTEGER NOT NULL DEFAULT 0,
    used_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE TABLE "peer_reviews" (
    request TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    selection TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    stage TEXT NOT NULL,
    first_reply TEXT NOT NULL DEFAULT '',
    first_reviewer TEXT NOT NULL DEFAULT 'claude',
    second_reviewer TEXT NOT NULL DEFAULT 'codex'
) STRICT;
CREATE TABLE "permissions" (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK(mode IN ('ask','risky','allow'))
) STRICT;
CREATE TABLE "project_creations" (
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    PRIMARY KEY(thread_id,request)
) STRICT;
CREATE TABLE project_features (
 id TEXT PRIMARY KEY CHECK(length(id)=32 AND id NOT GLOB '*[^0-9a-f]*'),
 project_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
 title TEXT NOT NULL,
 branch TEXT NOT NULL,
 base_branch TEXT,
 state TEXT NOT NULL CHECK(state IN ('active','parked','removing','merged','closed')),
 worktrees TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(worktrees)),
 kept_branches TEXT CHECK(kept_branches IS NULL OR json_valid(kept_branches)),
 created_at INTEGER NOT NULL,
 last_active_at INTEGER NOT NULL,
 merged_at INTEGER
) STRICT;
CREATE TABLE "project_folder_cards" (
    token TEXT PRIMARY KEY REFERENCES tool_approvals(token) ON DELETE CASCADE,
    decision TEXT NOT NULL UNIQUE,
    target TEXT NOT NULL,
    move_files INTEGER NOT NULL DEFAULT 0,
    stamp TEXT
) STRICT;
CREATE TABLE "project_parents" (
    org TEXT PRIMARY KEY,
    path TEXT NOT NULL UNIQUE
) STRICT;
CREATE TABLE "project_transfers" (
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    entry TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    PRIMARY KEY(thread_id,entry)
) STRICT;
CREATE TABLE "prompt_observations" (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    org TEXT NOT NULL,
    space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    pattern TEXT NOT NULL,
    correction INTEGER NOT NULL
) STRICT;
CREATE TABLE "proposal_activity" (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    at INTEGER NOT NULL
) STRICT;
CREATE TABLE "proposal_card" (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    proposal_id INTEGER NOT NULL REFERENCES today_proposals(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE "proposal_data" (
    proposal_id INTEGER PRIMARY KEY REFERENCES today_proposals(id) ON DELETE CASCADE,
    org TEXT NOT NULL,
    kind TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    spaces TEXT NOT NULL,
    action_names TEXT NOT NULL,
    UNIQUE(org,kind,fingerprint)
) STRICT;
CREATE TABLE "proposal_details" (
    proposal_id INTEGER PRIMARY KEY REFERENCES today_proposals(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    details TEXT NOT NULL
) STRICT;
CREATE TABLE "proposal_judgments" (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    outcome TEXT NOT NULL,
    record TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;
CREATE TABLE "proposal_scan" (
    org TEXT PRIMARY KEY,
    day TEXT NOT NULL
) STRICT;
CREATE TABLE "proposal_tool" (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    connector TEXT NOT NULL,
    action TEXT NOT NULL,
    at INTEGER NOT NULL
) STRICT;
CREATE TABLE "relay_notices" (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    delivered INTEGER NOT NULL DEFAULT 0 CHECK(delivered IN (0,1))
) STRICT;
CREATE TABLE "remote_codes" (
    digest TEXT PRIMARY KEY,
    org_ids TEXT NOT NULL CHECK(json_valid(org_ids)),
    writable INTEGER NOT NULL CHECK(writable IN (0,1)),
    expires INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE "remote_devices" (
    id TEXT PRIMARY KEY,
    digest TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    org_ids TEXT NOT NULL CHECK(json_valid(org_ids)),
    writable INTEGER NOT NULL CHECK(writable IN (0,1)),
    expires INTEGER NOT NULL
) STRICT;
CREATE TABLE "remote_preference" (
    id INTEGER PRIMARY KEY CHECK(id=1),
    restore INTEGER NOT NULL,
    error TEXT,
    local_port INTEGER,
    external_port INTEGER
, external_restore INTEGER NOT NULL DEFAULT 0 CHECK(external_restore IN (0,1)), external_error TEXT, funnel_local_port INTEGER) STRICT;
CREATE TABLE "renderer_connectors" (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL
) STRICT;
CREATE TABLE "renderer_feedback" (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    body TEXT NOT NULL
) STRICT;
CREATE TABLE "renderer_journal" (
    entry_id INTEGER PRIMARY KEY REFERENCES journal(id) ON DELETE CASCADE,
    public_id TEXT UNIQUE NOT NULL,
    metadata TEXT NOT NULL
) STRICT;
CREATE TABLE "renderer_queue_submissions" (
    request TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    row_id INTEGER NOT NULL
) STRICT;
CREATE TABLE "renderer_records" (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
) STRICT;
CREATE TABLE "renderer_submissions" (
    request TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE "restart_resume_links" (
    target TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    root TEXT NOT NULL
) STRICT;
CREATE TABLE "restart_resumes" (request TEXT PRIMARY KEY, created_at INTEGER NOT NULL DEFAULT (unixepoch())) STRICT;
CREATE TABLE "routine_runs" (
    id TEXT PRIMARY KEY,
    routine_id TEXT NOT NULL REFERENCES routines(id),
    cause TEXT NOT NULL,
    due INTEGER NOT NULL,
    thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
    state TEXT NOT NULL CHECK(state IN ('ready','cancelled','rejected','skipped','submitted','waiting','succeeded','failed','uncertain','skipped_precheck')),
    detail TEXT,
    UNIQUE(routine_id,cause)
) STRICT;
CREATE TABLE "routines" (
    id TEXT PRIMARY KEY,
    org TEXT NOT NULL,
    definition TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    next_at INTEGER,
    parent_id TEXT REFERENCES routines(id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE "run_activities" (
    id INTEGER PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL,
    text TEXT NOT NULL,
    detail TEXT NOT NULL,
    at INTEGER NOT NULL
) STRICT;
CREATE TABLE "run_jobs" (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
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
CREATE TABLE "run_lessons" (
    org TEXT NOT NULL,
    space_id TEXT NOT NULL,
    key TEXT NOT NULL,
    method TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('completed','failed','fallback','partial','incomplete','needs_input')),
    detail TEXT NOT NULL,
    duration_secs INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(org, space_id, key)
) STRICT;
CREATE TABLE "run_models" (
    run TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    model TEXT NOT NULL
) STRICT;
CREATE TABLE "run_origins" (
    job_id TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK(state IN ('queued','running','waiting','succeeded','failed','uncertain','cancelled')),
    at INTEGER NOT NULL
) STRICT;
CREATE TABLE "run_outcomes" (
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(thread_id,request)
) STRICT;
CREATE TABLE "run_policy" (
    id INTEGER PRIMARY KEY CHECK(id=1),
    stall INTEGER NOT NULL
) STRICT;
CREATE TABLE "runner_profiles" (
    id TEXT PRIMARY KEY,
    runner TEXT NOT NULL,
    label TEXT NOT NULL,
    account_hint TEXT NOT NULL DEFAULT '',
    org TEXT,
    is_active INTEGER NOT NULL DEFAULT 0 CHECK(is_active IN (0,1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE "runner_returns" (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    origin TEXT NOT NULL,
    profile TEXT NOT NULL,
    settings TEXT NOT NULL,
    target TEXT NOT NULL,
    reset INTEGER,
    since INTEGER NOT NULL
) STRICT;
CREATE TABLE "runner_scratch" (
    thread_id TEXT PRIMARY KEY,
    due INTEGER NOT NULL
) STRICT;
CREATE TABLE "runner_switch_attempts" (
    root TEXT NOT NULL,
    runner TEXT NOT NULL,
    PRIMARY KEY(root, runner)
) STRICT;
CREATE TABLE "runner_switches" (
    source TEXT PRIMARY KEY,
    target TEXT NOT NULL UNIQUE,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    root TEXT NOT NULL
) STRICT;
CREATE TABLE "saved_requests" (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    text TEXT NOT NULL,
    runner TEXT NOT NULL,
    done INTEGER NOT NULL CHECK(done IN (0,1)),
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;
CREATE TABLE "scripts" (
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
CREATE TABLE "soul_change_notice" (
    id INTEGER PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    org TEXT NOT NULL,
    before_rev INTEGER NOT NULL,
    after_rev INTEGER NOT NULL,
    diff_summary TEXT NOT NULL,
    acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1)),
    message_id INTEGER NOT NULL,
    UNIQUE(bot_id,after_rev)
) STRICT;
CREATE TABLE "spaces" (
    id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))),
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    org TEXT NOT NULL,
    path TEXT UNIQUE,
    connected INTEGER NOT NULL DEFAULT 1 CHECK(connected IN (0,1)),
    memory TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE TABLE "storage_reviews" (
    ticket TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    selected TEXT NOT NULL,
    items TEXT NOT NULL,
    expires INTEGER NOT NULL
) STRICT;
CREATE TABLE "swarm_boards" (
    id TEXT PRIMARY KEY,
    org TEXT NOT NULL,
    repo_root TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    project_id TEXT NOT NULL DEFAULT '',
    lead_thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
    lead_bot_id TEXT,
    staging_branch TEXT,
    staging_path TEXT,
    state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','done')),
    max_concurrent INTEGER NOT NULL DEFAULT 3,
    max_depth INTEGER NOT NULL DEFAULT 2,
    summary TEXT,
    updated_at INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE "swarm_members" (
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
CREATE TABLE "swarm_message_acks" (
    board_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    mention_handle TEXT NOT NULL,
    acked_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, message_id, mention_handle)
) STRICT;
CREATE TABLE "swarm_messages" (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    mentions_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(mentions_json)),
    artifacts_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(artifacts_json)),
    created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE "swarm_tasks" (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('open','claimed','done')),
    claimed_by TEXT,
    lease_until INTEGER,
    summary TEXT,
    artifacts_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(artifacts_json)),
    updated_at INTEGER NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    depends_on_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(depends_on_json)),
    branch TEXT
) STRICT;
CREATE TABLE "task_continuations" (
    request TEXT PRIMARY KEY,
    child_thread_id TEXT NOT NULL REFERENCES tasks(child_thread_id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    delivery TEXT UNIQUE NOT NULL
) STRICT;
CREATE TABLE "task_envelopes" (
    child_thread_id TEXT PRIMARY KEY REFERENCES tasks(child_thread_id) ON DELETE CASCADE,
    grants TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(grants)),
    refs TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(refs)),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE TABLE "tasks" (
    request TEXT PRIMARY KEY,
    parent_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    child_thread_id TEXT UNIQUE NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','uncertain','failed','cancelled','done','archived')),
    finished INTEGER,
    interrupted INTEGER NOT NULL DEFAULT 0 CHECK(interrupted IN (0,1))
, settled_at INTEGER, settled_by_bot INTEGER NOT NULL DEFAULT 0 CHECK(settled_by_bot IN (0,1)), settled_note TEXT NOT NULL DEFAULT '', leftover_tracked INTEGER NOT NULL DEFAULT 1 CHECK(leftover_tracked IN (0,1))) STRICT;
CREATE TABLE "thread_activity" (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    updated_at INTEGER
) STRICT;
CREATE TABLE "thread_checkpoints" (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    through INTEGER NOT NULL,
    summary TEXT NOT NULL
) STRICT;
CREATE TABLE "thread_context_sections" (
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    runner TEXT NOT NULL,
    section TEXT NOT NULL,
    digest TEXT NOT NULL,
    PRIMARY KEY(thread_id,runner,section)
) STRICT;
CREATE TABLE "thread_decisions" (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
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
CREATE TABLE "thread_run_settings" (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL,
    settings TEXT NOT NULL
) STRICT;
CREATE TABLE "thread_sessions" (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    runner TEXT NOT NULL,
    remote TEXT NOT NULL,
    profile_id TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE TABLE "threads" (
    id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))),
    space_id TEXT NOT NULL REFERENCES spaces(id),
    title TEXT NOT NULL,
    draft TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
    handoff INTEGER NOT NULL DEFAULT 0 CHECK(handoff IN (0,1)),
    compacted INTEGER NOT NULL DEFAULT 0 CHECK(compacted IN (0,1))
, feature_id TEXT REFERENCES project_features(id) ON DELETE SET NULL, writes_feature INTEGER NOT NULL DEFAULT 0 CHECK(writes_feature IN (0,1))) STRICT;
CREATE TABLE "tickets" (
    ticket TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    org TEXT NOT NULL,
    space_id TEXT NOT NULL,
    is_project INTEGER NOT NULL,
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
CREATE TABLE "today_balances" (
    org TEXT NOT NULL,
    service TEXT NOT NULL,
    value TEXT NOT NULL,
    unit TEXT NOT NULL,
    PRIMARY KEY(org,service)
) STRICT;
CREATE TABLE "today_briefing_messages" (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;
CREATE TABLE "today_dialogues" (
    request TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('started','done','failed'))
) STRICT;
CREATE TABLE "today_proposals" (
    id INTEGER PRIMARY KEY,
    org TEXT NOT NULL,
    title TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','saved','dismissed'))
) STRICT;
CREATE TABLE "tool_approvals" (
    token TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    tool TEXT NOT NULL DEFAULT '',
    call TEXT NOT NULL,
    ticket TEXT,
    expires INTEGER NOT NULL
) STRICT;
CREATE TABLE "usage_cursors" (
    digest TEXT PRIMARY KEY,
    stamp TEXT NOT NULL,
    cursor TEXT NOT NULL
) STRICT;
CREATE TABLE "usage_details" (event_id INTEGER PRIMARY KEY REFERENCES usage_events(id) ON DELETE CASCADE,
          turn INTEGER NOT NULL, from_log INTEGER NOT NULL CHECK(from_log IN (0,1)),
          input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
          cache_read_tokens INTEGER NOT NULL, cache_write_tokens INTEGER NOT NULL) STRICT;
CREATE TABLE "usage_events" (id INTEGER PRIMARY KEY, provider TEXT NOT NULL, source TEXT NOT NULL, event TEXT NOT NULL,
          session TEXT NOT NULL, model TEXT NOT NULL, at INTEGER NOT NULL, tokens INTEGER NOT NULL,
          usd REAL, UNIQUE(provider,source,event)) STRICT;
CREATE TABLE "usage_limits" (
    provider TEXT NOT NULL,
    profile_id TEXT NOT NULL DEFAULT '',
    bucket TEXT NOT NULL,
    used REAL NOT NULL,
    reset INTEGER NOT NULL,
    seen INTEGER NOT NULL,
    PRIMARY KEY(provider,profile_id,bucket)
) STRICT;
CREATE TABLE "usage_log_meta" (event_id INTEGER PRIMARY KEY REFERENCES usage_events(id) ON DELETE CASCADE,
          profile TEXT NOT NULL, hour INTEGER NOT NULL, long_context INTEGER NOT NULL CHECK(long_context IN (0,1))) STRICT;
CREATE TABLE "usage_signals" (
    provider TEXT NOT NULL,
    session TEXT NOT NULL,
    at INTEGER NOT NULL,
    category TEXT NOT NULL,
    position INTEGER NOT NULL,
    from_app INTEGER NOT NULL,
    PRIMARY KEY(at,provider,session,category,position)
) STRICT;
CREATE TABLE "wait_group_items" (
    job_id TEXT NOT NULL REFERENCES run_jobs(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    target TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done','failed')),
    outcome TEXT,
    PRIMARY KEY(job_id,idx)
) STRICT;
CREATE TABLE "wait_resumes" (
    job_id TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,
    options TEXT NOT NULL,
    followup_id INTEGER UNIQUE,
    lease INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE "wait_roots" (
    job_id TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,
    root TEXT NOT NULL
) STRICT;
CREATE TABLE "weekly_memory_candidates" (
    org_scope TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    scope_kind TEXT NOT NULL,
    kind TEXT NOT NULL,
    pattern TEXT NOT NULL,
    example TEXT NOT NULL,
    promoted_from_ids TEXT NOT NULL,
    PRIMARY KEY(org_scope,project_id,scope_kind,kind,pattern)
) STRICT;
CREATE TABLE "worker_hosts" (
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
CREATE TABLE "workflow_runs" (
    id TEXT PRIMARY KEY,
    artifact TEXT NOT NULL,
    org TEXT NOT NULL,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('running','check','ask','approval','failed','uncertain','stopped','done')),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE TABLE "worktree_locks" (
    ticket INTEGER PRIMARY KEY,
    process TEXT NOT NULL,
    root BLOB NOT NULL,
    owner_thread_id TEXT NOT NULL,
    command TEXT NOT NULL,
    acquired_at INTEGER
) STRICT;
CREATE INDEX async_pending ON async_results(handled) WHERE handled=0;
CREATE INDEX automatic_run_date ON automatic_run_records(created_at);
CREATE INDEX background_queue ON background_commands(state);
CREATE INDEX bot_auto_due ON bot_auto(state);
CREATE INDEX bot_flow_thread ON bot_flows(thread_id);
CREATE INDEX bot_log_recent ON bot_log(bot_id,date DESC,id DESC);
CREATE INDEX bot_plans_bot ON bot_plans(bot_id);
CREATE INDEX bot_proposals_org ON bot_proposals(org,state);
CREATE INDEX bot_proposals_pending ON bot_proposals(id) WHERE state='pending';
CREATE INDEX bot_receipts_due ON bot_receipts(due);
CREATE INDEX client_request_device ON client_requests(device,expires);
CREATE INDEX client_request_org ON client_requests(org,expires);
CREATE INDEX creative_jobs_due ON creative_jobs(state,due);
CREATE UNIQUE INDEX custom_provider_profiles_active_idx
    ON custom_provider_profiles(provider_id) WHERE is_active = 1;
CREATE INDEX deliveries_by_thread ON deliveries(thread_id,state);
CREATE INDEX followups_order ON followups(thread_id,state,rank,id);
CREATE UNIQUE INDEX improvement_verifications_proposal ON improvement_verifications(proposal_id);
CREATE INDEX inbox_analysis_pending ON inbox_analysis(due) WHERE result IS NULL AND attempts<3;
CREATE INDEX inbox_errors_group ON inbox_error_members(inbox_source_id,group_id);
CREATE INDEX inbox_feedback ON notices(inbox_source_id,place,sender,reacted);
CREATE INDEX inbox_handoff_message ON inbox_handoffs(message_id);
CREATE INDEX inbox_sources_by_org ON inbox_sources(org,id);
CREATE INDEX journal_scope_date ON journal(org,day);
CREATE INDEX mail_by_source ON conversation_mail(source_thread_id);
CREATE INDEX media_links_by_object ON media_links(digest,thread_id);
CREATE INDEX memories_by_org_scope ON memories(org,scope_kind,archived,id);
CREATE INDEX memories_by_space ON memories(space_id,id);
CREATE INDEX memories_source_ref ON memories(source_ref);
CREATE INDEX messages_by_edit ON messages(thread_id,edit_version);
CREATE INDEX messages_by_thread ON messages(thread_id,id);
CREATE INDEX notices_pending ON relay_notices(thread_id,delivered,message_id);
CREATE INDEX notices_todo ON notices(todo_id) WHERE todo_id IS NOT NULL;
CREATE INDEX peer_reviews_by_thread ON peer_reviews(thread_id);
CREATE INDEX pending_by_thread ON thread_decisions(thread_id,state);
CREATE INDEX project_features_project_state ON project_features(project_id,state,last_active_at);
CREATE INDEX proposal_activity_at ON proposal_activity(at);
CREATE INDEX proposal_day ON proposal_details(day);
CREATE INDEX proposal_tool_at ON proposal_tool(at);
CREATE INDEX repeated_prompts ON prompt_observations(org,space_id,pattern);
CREATE INDEX restart_resume_links_root_thread ON restart_resume_links(root, thread_id);
CREATE INDEX restart_resumes_created ON restart_resumes(created_at);
CREATE INDEX routine_pending ON routine_runs(state,due);
CREATE INDEX routine_runs_thread ON routine_runs(thread_id);
CREATE INDEX routines_after ON routines(parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX routines_by_org ON routines(org);
CREATE INDEX routines_due ON routines(next_at) WHERE enabled=1 AND next_at IS NOT NULL;
CREATE INDEX run_activities_thread ON run_activities(thread_id,id);
CREATE INDEX run_jobs_running_lease ON run_jobs(lease_until) WHERE state='running';
CREATE INDEX run_jobs_state ON run_jobs(state,started);
CREATE INDEX run_jobs_thread ON run_jobs(thread_id);
CREATE INDEX run_jobs_wait ON run_jobs(subject) WHERE subject IS NOT NULL;
CREATE INDEX run_jobs_wait_next ON run_jobs(next_at) WHERE subject IS NOT NULL;
CREATE INDEX run_lessons_space ON run_lessons(org, space_id, updated_at DESC);
CREATE UNIQUE INDEX runner_profiles_active_idx
    ON runner_profiles(runner) WHERE is_active = 1;
CREATE INDEX saved_requests_org ON saved_requests(org,id);
CREATE INDEX swarm_members_thread ON swarm_members(thread_id);
CREATE INDEX task_continuations_child ON task_continuations(child_thread_id);
CREATE INDEX tasks_finished ON tasks(state,finished);
CREATE INDEX tasks_parent ON tasks(parent_thread_id);
CREATE INDEX threads_by_space ON threads(space_id,archived);
CREATE INDEX threads_feature ON threads(feature_id);
CREATE INDEX tickets_by_thread ON tickets(thread_id);
CREATE INDEX today_messages_at ON "today_briefing_messages"(at);
CREATE INDEX usage_period ON usage_events(at);
CREATE INDEX usage_session ON usage_events(provider,session,source);
CREATE INDEX usage_source_session ON usage_events(source,session);
CREATE INDEX wait_roots_root ON wait_roots(root);
CREATE INDEX workflow_runs_state ON workflow_runs(state,updated_at);
CREATE INDEX workflow_runs_thread ON workflow_runs(thread_id);
CREATE INDEX worktree_queue ON worktree_locks(process,root,ticket);
CREATE TRIGGER bot_memory_revision AFTER UPDATE OF memory ON spaces
        WHEN new.kind='bot' AND new.memory!=old.memory BEGIN
          INSERT INTO bot_profile_revisions VALUES(new.id,1)
            ON CONFLICT(bot_id) DO UPDATE SET revision=revision+1;
        END;
CREATE TRIGGER decision_placed AFTER INSERT ON thread_decisions WHEN new.placed IS NULL
        BEGIN UPDATE thread_decisions SET placed=coalesce((SELECT max(id) FROM messages),0) WHERE id=new.id; END;
CREATE TRIGGER detail_conversation_context_delete AFTER delete ON conversation_context
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=old.thread_id)
            BEGIN INSERT INTO detail_versions(thread_id,controls) VALUES(old.thread_id,1)
            ON CONFLICT(thread_id) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_conversation_context_insert AFTER insert ON conversation_context
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=new.thread_id)
            BEGIN INSERT INTO detail_versions(thread_id,controls) VALUES(new.thread_id,1)
            ON CONFLICT(thread_id) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_conversation_context_update AFTER update ON conversation_context
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=new.thread_id)
            BEGIN INSERT INTO detail_versions(thread_id,controls) VALUES(new.thread_id,1)
            ON CONFLICT(thread_id) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_followups_delete AFTER delete ON followups
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=old.thread_id)
            BEGIN INSERT INTO detail_versions(thread_id,controls) VALUES(old.thread_id,1)
            ON CONFLICT(thread_id) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_followups_insert AFTER insert ON followups
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=new.thread_id)
            BEGIN INSERT INTO detail_versions(thread_id,controls) VALUES(new.thread_id,1)
            ON CONFLICT(thread_id) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_followups_update AFTER update ON followups
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=new.thread_id)
            BEGIN INSERT INTO detail_versions(thread_id,controls) VALUES(new.thread_id,1)
            ON CONFLICT(thread_id) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_message_attachments_delete AFTER delete ON message_attachments
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=(SELECT thread_id FROM messages WHERE id=old.message_id))
            BEGIN INSERT INTO detail_versions(thread_id,reset) VALUES((SELECT thread_id FROM messages WHERE id=old.message_id),1)
            ON CONFLICT(thread_id) DO UPDATE SET reset=reset+1; END;
CREATE TRIGGER detail_message_attachments_insert AFTER insert ON message_attachments
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=(SELECT thread_id FROM messages WHERE id=new.message_id))
            BEGIN INSERT INTO detail_versions(thread_id,reset) VALUES((SELECT thread_id FROM messages WHERE id=new.message_id),1)
            ON CONFLICT(thread_id) DO UPDATE SET reset=reset+1; END;
CREATE TRIGGER detail_message_attachments_update AFTER update ON message_attachments
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=(SELECT thread_id FROM messages WHERE id=new.message_id))
            BEGIN INSERT INTO detail_versions(thread_id,reset) VALUES((SELECT thread_id FROM messages WHERE id=new.message_id),1)
            ON CONFLICT(thread_id) DO UPDATE SET reset=reset+1; END;
CREATE TRIGGER detail_message_edit
        AFTER UPDATE OF body,role,request ON messages
        WHEN new.edit_version=old.edit_version AND (new.body IS NOT old.body OR new.role IS NOT old.role OR new.request IS NOT old.request)
        BEGIN UPDATE messages SET edit_version=1+(SELECT max(edit_version) FROM messages WHERE thread_id=new.thread_id) WHERE id=new.id; END;
CREATE TRIGGER detail_messages_delete AFTER delete ON messages
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=old.thread_id)
            BEGIN INSERT INTO detail_versions(thread_id,reset) VALUES(old.thread_id,1)
            ON CONFLICT(thread_id) DO UPDATE SET reset=reset+1; END;
CREATE TRIGGER detail_run_activities_delete AFTER delete ON run_activities
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=old.thread_id)
            BEGIN INSERT INTO detail_versions(thread_id,controls) VALUES(old.thread_id,1)
            ON CONFLICT(thread_id) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_run_activities_insert AFTER insert ON run_activities
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=new.thread_id)
            BEGIN INSERT INTO detail_versions(thread_id,controls) VALUES(new.thread_id,1)
            ON CONFLICT(thread_id) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_run_activities_update AFTER update ON run_activities
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=new.thread_id)
            BEGIN INSERT INTO detail_versions(thread_id,controls) VALUES(new.thread_id,1)
            ON CONFLICT(thread_id) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_thread_decisions_insert AFTER INSERT ON thread_decisions
            BEGIN INSERT INTO detail_versions(thread_id,controls) SELECT id,1 FROM threads WHERE id IN(new.thread_id,
                (SELECT parent_thread_id FROM tasks WHERE child_thread_id=new.thread_id),
                (SELECT p.parent_thread_id FROM tasks p WHERE p.child_thread_id=(SELECT parent_thread_id FROM tasks WHERE child_thread_id=new.thread_id)))
            ON CONFLICT(thread_id) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_thread_decisions_update AFTER UPDATE OF state,answer ON thread_decisions
            BEGIN INSERT INTO detail_versions(thread_id,controls) SELECT id,1 FROM threads WHERE id IN(new.thread_id,
                (SELECT parent_thread_id FROM tasks WHERE child_thread_id=new.thread_id),
                (SELECT p.parent_thread_id FROM tasks p WHERE p.child_thread_id=(SELECT parent_thread_id FROM tasks WHERE child_thread_id=new.thread_id)))
            ON CONFLICT(thread_id) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER feedback_added AFTER INSERT ON renderer_feedback BEGIN INSERT OR REPLACE INTO feedback_order(message_id) VALUES(new.message_id); END;
CREATE TRIGGER feedback_updated AFTER UPDATE ON renderer_feedback BEGIN DELETE FROM feedback_order WHERE message_id=old.message_id; INSERT INTO feedback_order(message_id) VALUES(new.message_id); END;
CREATE TRIGGER followups_forget_reused_submission AFTER INSERT ON followups BEGIN UPDATE renderer_queue_submissions SET row_id=0 WHERE row_id=new.id; END;
CREATE TRIGGER forget_client_requests AFTER DELETE ON remote_devices BEGIN DELETE FROM client_requests WHERE device=OLD.id; END;
CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
            INSERT INTO memories_fts(memories_fts,rowid,body,excerpt) VALUES('delete',old.id,old.body,old.excerpt);
        END;
CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
            INSERT INTO memories_fts(rowid,body,excerpt) VALUES(new.id,new.body,new.excerpt);
        END;
CREATE TRIGGER memories_au AFTER UPDATE ON memories BEGIN
            INSERT INTO memories_fts(memories_fts,rowid,body,excerpt) VALUES('delete',old.id,old.body,old.excerpt);
            INSERT INTO memories_fts(rowid,body,excerpt) VALUES(new.id,new.body,new.excerpt);
        END;
CREATE TRIGGER messages_ad AFTER DELETE ON messages WHEN old.internal=0 BEGIN
    INSERT INTO messages_fts(messages_fts,rowid,body) VALUES('delete',old.id,old.body);
END;
CREATE TRIGGER messages_ai AFTER INSERT ON messages WHEN new.internal=0 BEGIN
    INSERT INTO messages_fts(rowid,body) VALUES(new.id,new.body);
END;
CREATE TRIGGER messages_au AFTER UPDATE OF body,internal ON messages BEGIN
    INSERT INTO messages_fts(messages_fts,rowid,body) SELECT 'delete',old.id,old.body WHERE old.internal=0;
    INSERT INTO messages_fts(rowid,body) SELECT new.id,new.body WHERE new.internal=0;
END;
CREATE TRIGGER renderer_thread_created AFTER INSERT ON threads BEGIN
           INSERT INTO thread_activity(thread_id,updated_at) VALUES(new.id,unixepoch());
         END;
CREATE TRIGGER run_first_state AFTER INSERT ON run_jobs BEGIN
                 INSERT INTO run_origins(job_id,state,at) VALUES(new.id,new.state,new.next_at);
             END;
CREATE TRIGGER runner_scratch_finished AFTER UPDATE OF state ON deliveries
WHEN NEW.state<>'submitted' BEGIN UPDATE runner_scratch SET due=unixepoch()+604800 WHERE thread_id=NEW.thread_id; END;
CREATE TRIGGER wait_resumes_clear_deleted_followup AFTER DELETE ON followups
             BEGIN DELETE FROM wait_resumes WHERE followup_id=old.id; END;
