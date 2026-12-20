CREATE TABLE balance_sources (
    org TEXT NOT NULL,
    service TEXT NOT NULL,
    config TEXT NOT NULL,
    PRIMARY KEY(org,service),
    FOREIGN KEY(org,service) REFERENCES today_balances(org,service) ON DELETE CASCADE
) STRICT;

CREATE TABLE custom_provider_profiles (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES custom_providers(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    vault_key_alias TEXT NOT NULL DEFAULT '',
    org_id TEXT,
    is_active INTEGER NOT NULL DEFAULT 0 CHECK(is_active IN (0,1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE custom_providers (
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

CREATE TABLE runner_profiles (
    id TEXT PRIMARY KEY,
    runner TEXT NOT NULL,
    label TEXT NOT NULL,
    account_hint TEXT NOT NULL DEFAULT '',
    org_id TEXT,
    is_active INTEGER NOT NULL DEFAULT 0 CHECK(is_active IN (0,1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE today_balances (
    org TEXT NOT NULL,
    service TEXT NOT NULL,
    value TEXT NOT NULL,
    unit TEXT NOT NULL,
    PRIMARY KEY(org,service)
) STRICT;

CREATE TABLE usage_cursors (
    digest TEXT PRIMARY KEY,
    stamp TEXT NOT NULL,
    cursor TEXT NOT NULL
) STRICT;

CREATE TABLE usage_limits (
    provider TEXT NOT NULL,
    profile_id TEXT NOT NULL DEFAULT '',
    bucket TEXT NOT NULL,
    used REAL NOT NULL,
    reset INTEGER NOT NULL,
    seen INTEGER NOT NULL,
    PRIMARY KEY(provider,profile_id,bucket)
) STRICT;

CREATE TABLE usage_signals (
    provider TEXT NOT NULL,
    session TEXT NOT NULL,
    at INTEGER NOT NULL,
    category TEXT NOT NULL,
    position INTEGER NOT NULL,
    from_app INTEGER NOT NULL,
    PRIMARY KEY(at,provider,session,category,position)
) STRICT;
