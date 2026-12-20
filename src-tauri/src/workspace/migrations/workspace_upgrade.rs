use super::{consolidate, run_step, schedule_zones, stored_keys, strict, Result, Up};
use rusqlite::Transaction;
use std::path::Path;

struct Step {
    name: &'static str,
    up: Up,
    #[cfg(test)]
    destructive: bool,
    #[cfg(test)]
    rebuilds: bool,
}

const STEPS: &[Step] = &[
    Step {
        name: "drop_dead_tables",
        up: Up::Sql(
            "DROP TABLE IF EXISTS inquiry_candidates;
             DROP TABLE IF EXISTS inquiry_runs;
             DROP TABLE IF EXISTS inquiry_rules;
             DROP TABLE IF EXISTS skill_drafts;
             DROP TABLE IF EXISTS skill_last;
             DROP TABLE IF EXISTS skill_routes;
             DROP TABLE IF EXISTS migration_last_report;
             DROP TABLE IF EXISTS thread_context;
             DROP TABLE IF EXISTS journal_captures;
             DROP TABLE IF EXISTS journal_destinations;
             DROP TABLE IF EXISTS browser_publications;
             DELETE FROM migration_ids WHERE kind NOT IN ('message', 'project');",
        ),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "indexes",
        up: Up::Sql(
            "CREATE INDEX run_jobs_thread ON run_jobs(thread);
             CREATE INDEX notices_todo ON notices(todo) WHERE todo IS NOT NULL;
             CREATE INDEX wait_roots_root ON wait_roots(root);
             CREATE INDEX restart_resume_links_root_thread ON restart_resume_links(root, thread);
             CREATE INDEX memories_source_ref ON memories(source_ref);",
        ),
        #[cfg(test)]
        destructive: false,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "move_state_triggers",
        up: Up::Sql(
            "DROP TRIGGER IF EXISTS creative_receipt;
             DROP TRIGGER IF EXISTS bot_report_fallback;
             DROP TRIGGER IF EXISTS background_receipt;
             DROP TRIGGER IF EXISTS bot_waiting_receipt;
             DROP TRIGGER IF EXISTS bot_resolved_receipt;
             DROP TRIGGER IF EXISTS task_ended;
             DROP TRIGGER IF EXISTS task_put_away;
             DROP TRIGGER IF EXISTS task_restarted;",
        ),
        #[cfg(test)]
        destructive: false,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "thread_handoff",
        up: Up::Run(|tx| consolidate::flag(tx, "thread_handoff", "thread", "threads", "id", "handoff")),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "thread_compacted",
        up: Up::Run(|tx| consolidate::flag(tx, "thread_compacted", "thread", "threads", "id", "compacted")),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "inbox_archived",
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_archived", "notice", "notices", "id", "archived")),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "inbox_paused",
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_paused", "source", "inbox_sources", "id", "paused")),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "inbox_partial",
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_partial", "source", "inbox_sources", "id", "partial")),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "inbox_watch_sync",
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_watch_sync", "bot", "bot_renderer_settings", "bot", "watch_synced")),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "disabled_workers",
        up: Up::Run(|tx| consolidate::flag(tx, "disabled_workers", "id", "worker_hosts", "id", "disabled")),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "inbox_alert_messages",
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_alert_messages", "message", "messages", "id", "inbox_alert")),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "message_timestamps",
        up: Up::Run(consolidate::message_timestamps),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: true,
    },
    Step {
        name: "peer_reviewers",
        up: Up::Run(consolidate::peer_reviewers),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "rename_inferred_feedback",
        up: Up::Sql("ALTER TABLE message_feedback RENAME TO inferred_feedback"),
        #[cfg(test)]
        destructive: false,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "usage_event_keys",
        up: Up::Run(consolidate::usage_event_keys),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: true,
    },
    Step {
        name: "run_job_projections",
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
        #[cfg(test)]
        destructive: false,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "restart_resume_timestamps",
        up: Up::Run(consolidate::restart_resume_timestamps),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: true,
    },
    Step {
        name: "strict_deployment",
        up: Up::Run(strict::deployment),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: true,
    },
    Step {
        name: "strict_conversation",
        up: Up::Run(strict::conversation),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: true,
    },
    Step {
        name: "strict_inbox",
        up: Up::Run(strict::inbox),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: true,
    },
    Step {
        name: "strict_jobs",
        up: Up::Run(strict::jobs),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: true,
    },
    Step {
        name: "strict_usage",
        up: Up::Run(strict::usage),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: true,
    },
    Step {
        name: "strict_bot",
        up: Up::Run(strict::bot),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: true,
    },
    Step {
        name: "strict_workspace",
        up: Up::Run(strict::workspace),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: true,
    },
    Step {
        name: "rename_workspace_storage",
        up: Up::Sql(include_str!("rename_columns.sql")),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "normalize_stored_workspace_keys",
        up: Up::Run(stored_keys::migrate),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: false,
    },
    Step {
        name: "schedule_zones",
        up: Up::RunProfile(schedule_zones::migrate),
        #[cfg(test)]
        destructive: true,
        #[cfg(test)]
        rebuilds: false,
    },
];

// The workspace runner supplies the transaction and checks foreign keys before committing v2.
pub(super) fn run(tx: &Transaction, root: &Path) -> Result<()> {
    for step in STEPS {
        run_step(&step.up, tx, root).map_err(|reason| format!("{}: {reason}", step.name))?;
    }
    Ok(())
}

// Keep the original fixture boundaries available only to unit tests.
#[cfg(test)]
pub(crate) fn fixture_steps() -> Vec<super::Migration> {
    let mut steps = vec![super::MIGRATIONS[0]];
    steps.extend(
        STEPS
            .iter()
            .enumerate()
            .map(|(index, step)| super::Migration {
                version: index as i64 + 2,
                name: step.name,
                destructive: step.destructive,
                rebuilds: step.rebuilds,
                up: step.up,
            }),
    );
    steps
}
