CREATE TABLE deployment_cache (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL CHECK(json_valid(value))
) STRICT;
