ALTER TABLE remote_preference ADD COLUMN external_restore INTEGER NOT NULL DEFAULT 0 CHECK(external_restore IN (0,1));
ALTER TABLE remote_preference ADD COLUMN external_error TEXT;
ALTER TABLE remote_preference ADD COLUMN funnel_local_port INTEGER;
