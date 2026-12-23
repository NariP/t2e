CREATE TABLE overlay_shortcuts (
    request TEXT PRIMARY KEY,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    uses INTEGER NOT NULL DEFAULT 0,
    used_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
