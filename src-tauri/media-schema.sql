CREATE TABLE IF NOT EXISTS media_objects (
    digest TEXT PRIMARY KEY,
    size INTEGER NOT NULL CHECK(size >= 0),
    created_at INTEGER NOT NULL,
    unlinked_at INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS media_chunks (
    digest TEXT NOT NULL REFERENCES media_objects(digest) ON DELETE CASCADE,
    sequence INTEGER NOT NULL CHECK(sequence >= 0),
    data BLOB NOT NULL,
    PRIMARY KEY(digest,sequence)
) STRICT;
