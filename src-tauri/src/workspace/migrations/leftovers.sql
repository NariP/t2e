ALTER TABLE tasks ADD COLUMN settled_at INTEGER;
ALTER TABLE tasks ADD COLUMN settled_by_bot INTEGER NOT NULL DEFAULT 0 CHECK(settled_by_bot IN (0,1));
ALTER TABLE tasks ADD COLUMN settled_note TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN leftover_tracked INTEGER NOT NULL DEFAULT 1 CHECK(leftover_tracked IN (0,1));
UPDATE tasks SET leftover_tracked=0 WHERE state IN ('done','archived');
