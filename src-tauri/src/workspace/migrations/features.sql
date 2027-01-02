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
CREATE INDEX project_features_project_state ON project_features(project_id,state,last_active_at);
ALTER TABLE threads ADD COLUMN feature_id TEXT REFERENCES project_features(id) ON DELETE SET NULL;
ALTER TABLE threads ADD COLUMN writes_feature INTEGER NOT NULL DEFAULT 0 CHECK(writes_feature IN (0,1));
CREATE INDEX threads_feature ON threads(feature_id);
