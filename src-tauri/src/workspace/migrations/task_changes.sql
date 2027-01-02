ALTER TABLE bot_auto_risk ADD COLUMN changes TEXT CHECK(changes IS NULL OR json_valid(changes));
