use super::Result;
use crate::{clock, err};
use rusqlite::{Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use std::path::Path;

pub(super) fn migrate(tx: &Transaction<'_>, root: &Path) -> Result<()> {
    let (zone, missing) = clock::refresh_user_zone(root)?;
    if missing {
        eprintln!("Computer time zone unavailable. t2e is using UTC.");
    }
    tx.execute_batch(
        "ALTER TABLE inbox_calendar_snapshot ADD COLUMN end_at INTEGER;
         ALTER TABLE inbox_calendar_snapshot ADD COLUMN all_day TEXT;",
    )
    .map_err(err)?;
    let routines = tx
        .execute(
            "UPDATE routines SET definition=CASE WHEN json_extract(definition,'$.trigger.kind')='clock'
              THEN json_set(definition,'$.trigger.tz',?1,'$.trigger.inferredZone',json('true'))
              ELSE json_set(definition,'$.trigger.tz',?1) END
         WHERE (json_extract(definition,'$.trigger.kind')='cron'
            OR (json_extract(definition,'$.trigger.kind')='clock'
                AND json_extract(definition,'$.trigger.repeat') IN ('daily','weekly','weekdays')))
           AND coalesce(trim(json_extract(definition,'$.trigger.tz')),'') IN ('','local')",
            [zone.name()],
        )
        .map_err(err)?;
    let reports = tx
        .execute(
            "UPDATE bot_report SET tz=?1 WHERE coalesce(trim(tz),'') IN ('','local')",
            [zone.name()],
        )
        .map_err(err)?;
    if missing || routines + reports > 0 {
        tx.execute(
            "INSERT INTO renderer_records(key,value) VALUES('migration-schedule-zone-v28',?1)",
            [serde_json::to_string(&Notice {
                zone: zone.name().to_owned(),
                missing,
                converted: routines + reports > 0,
            })
            .map_err(err)?],
        )
        .map_err(err)?;
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
pub(super) struct Notice {
    pub zone: String,
    missing: bool,
    converted: bool,
}

pub(super) fn pending(db: &Connection) -> Result<Option<Notice>> {
    let stored: Option<String> = db
        .query_row(
            "SELECT value FROM renderer_records WHERE key='migration-schedule-zone-v28'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(err)?;
    stored
        .map(|value| serde_json::from_str(&value).map_err(err))
        .transpose()
}

pub(super) fn acknowledge(db: &Connection) -> Result<()> {
    db.execute(
        "DELETE FROM renderer_records WHERE key='migration-schedule-zone-v28'",
        [],
    )
    .map_err(err)?;
    Ok(())
}

pub fn show(root: &Path) -> Result<()> {
    let Some(_notice_lock) = super::exclusive_file(root, "schedule-zone-notice.lock")? else {
        return Ok(());
    };
    let db = super::database(root)?;
    let Some(notice) = pending(&db)? else {
        return Ok(());
    };
    let mut description = String::new();
    if notice.missing {
        description.push_str("The computer time zone could not be read. t2e is using UTC. ");
    }
    if notice.converted {
        description.push_str(&format!("Your existing local routines and bot reports now use {}. You can change their time zone together in Settings or by asking in a conversation. Select the upgrade correction option if the computer time zone was wrong.", notice.zone));
    }
    rfd::MessageDialog::new()
        .set_title("Schedule time zones updated")
        .set_description(description)
        .show();
    acknowledge(&db)
}
