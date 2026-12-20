use super::{consolidate, Migration, Up};

const S3B: &[Migration] = &[
    Migration {
        version: 5,
        name: "thread_handoff",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "thread_handoff", "thread", "threads", "id", "handoff")),
    },
    Migration {
        version: 6,
        name: "thread_compacted",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "thread_compacted", "thread", "threads", "id", "compacted")),
    },
    Migration {
        version: 7,
        name: "inbox_archived",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_archived", "notice", "notices", "id", "archived")),
    },
    Migration {
        version: 8,
        name: "inbox_paused",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_paused", "source", "inbox_sources", "id", "paused")),
    },
    Migration {
        version: 9,
        name: "inbox_partial",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_partial", "source", "inbox_sources", "id", "partial")),
    },
    Migration {
        version: 10,
        name: "inbox_watch_sync",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_watch_sync", "bot", "bot_renderer_settings", "bot", "watch_synced")),
    },
    Migration {
        version: 11,
        name: "disabled_workers",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "disabled_workers", "id", "worker_hosts", "id", "disabled")),
    },
    Migration {
        version: 12,
        name: "inbox_alert_messages",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_alert_messages", "message", "messages", "id", "inbox_alert")),
    },
    Migration {
        version: 13,
        name: "message_timestamps",
        destructive: true,
        rebuilds: true,
        up: Up::Run(consolidate::message_timestamps),
    },
    Migration {
        version: 14,
        name: "peer_reviewers",
        destructive: true,
        rebuilds: false,
        up: Up::Run(consolidate::peer_reviewers),
    },
    Migration {
        version: 15,
        name: "rename_inferred_feedback",
        destructive: false,
        rebuilds: false,
        up: Up::Sql("ALTER TABLE message_feedback RENAME TO inferred_feedback"),
    },
    Migration {
        version: 16,
        name: "usage_event_keys",
        destructive: true,
        rebuilds: true,
        up: Up::Run(consolidate::usage_event_keys),
    },
    Migration {
        version: 17,
        name: "run_job_projections",
        destructive: false,
        rebuilds: false,
        up: Up::Sql(
            "ALTER TABLE run_jobs ADD COLUMN state TEXT GENERATED ALWAYS AS(json_extract(record,'$.state')) VIRTUAL;
             ALTER TABLE run_jobs ADD COLUMN next_at INTEGER GENERATED ALWAYS AS(json_extract(record,'$.nextAt')) VIRTUAL;
             ALTER TABLE run_jobs ADD COLUMN lease_until INTEGER GENERATED ALWAYS AS(json_extract(record,'$.leaseUntil')) VIRTUAL;
             DROP INDEX run_jobs_state;
             CREATE INDEX run_jobs_state ON run_jobs(state,started);
             CREATE INDEX run_jobs_wait_next ON run_jobs(next_at) WHERE subject IS NOT NULL;
             CREATE INDEX run_jobs_running_lease ON run_jobs(lease_until) WHERE state='running';
             DROP TRIGGER run_first_state;
             CREATE TRIGGER run_first_state AFTER INSERT ON run_jobs BEGIN
                 INSERT INTO run_origins(job,state,at) VALUES(new.id,new.state,new.next_at);
             END;"
        ),
    },
    Migration {
        version: 18,
        name: "restart_resume_timestamps",
        destructive: true,
        rebuilds: true,
        up: Up::Run(consolidate::restart_resume_timestamps),
    },
];
