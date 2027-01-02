ALTER TABLE project_worktrees ADD COLUMN kept_branches TEXT CHECK(kept_branches IS NULL OR json_valid(kept_branches));
