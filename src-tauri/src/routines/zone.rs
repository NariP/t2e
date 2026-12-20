use super::model::{self, Repeat, Result, Trigger};
use crate::{clock, err};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::Serialize;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
pub struct ScheduleZoneChanges {
    routines: usize,
    reports: usize,
}

pub(super) fn change(
    db: &mut Connection,
    org: &str,
    name: &str,
    correct_migration: bool,
) -> Result<ScheduleZoneChanges> {
    if org.is_empty() || org == "all" {
        return Err("Choose one organization.".into());
    }
    let zone = clock::parse(name)?;
    let default = clock::zone_for(db);
    let now = clock::now();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let mut query = tx
        .prepare(
            "SELECT id,definition FROM routines WHERE org=?1
           AND (json_extract(definition,'$.trigger.kind')='cron'
            OR (json_extract(definition,'$.trigger.kind')='clock'
                AND json_extract(definition,'$.trigger.repeat') IN ('daily','weekly','weekdays')))
           AND coalesce(json_extract(definition,'$.trigger.tz'),'')<>?2",
        )
        .map_err(err)?;
    let rows = query
        .query_map(params![org, zone.name()], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(query);
    let mut routines = 0;
    for (id, raw) in rows {
        let mut definition: serde_json::Value = serde_json::from_str(&raw).map_err(err)?;
        let trigger: Trigger =
            serde_json::from_value(definition["trigger"].clone()).map_err(err)?;
        let next = match trigger {
            Trigger::Cron { expr, .. } => Some(model::cron_after(&expr, zone, now)?),
            Trigger::Clock {
                at,
                repeat,
                tz,
                wall,
                inferred_zone,
            } if repeat != Repeat::Once => {
                let old = clock::scheduled_zone(tz.as_deref(), default)?;
                let wall = if correct_migration && inferred_zone == Some(true) {
                    model::wall_anchor(at, zone)?
                } else {
                    match wall {
                        Some(wall) => wall,
                        None => model::wall_anchor(at, old)?,
                    }
                };
                let anchor = clock::resolve(wall, zone)
                    .ok_or("Invalid schedule time.")?
                    .timestamp();
                definition["trigger"]["at"] = serde_json::Value::from(anchor);
                if let Some(trigger) = definition["trigger"].as_object_mut() {
                    trigger.remove("inferredZone");
                }
                definition["trigger"]["wall"] = serde_json::to_value(wall).map_err(err)?;
                model::advance_in(at, repeat, Some(wall), now, zone)?
            }
            _ => continue,
        };
        definition["trigger"]["tz"] = serde_json::Value::String(zone.name().to_owned());
        routines += tx
            .execute(
                "UPDATE routines SET definition=?1,next_at=?2 WHERE id=?3 AND org=?4",
                params![
                    serde_json::to_string(&definition).map_err(err)?,
                    next,
                    id,
                    org
                ],
            )
            .map_err(err)?;
    }
    let reports = tx
        .execute(
            "UPDATE bot_report SET tz=?2 WHERE coalesce(tz,'')<>?2 AND bot_id IN
            (SELECT id FROM spaces WHERE org=?1 AND kind='bot')",
            params![org, zone.name()],
        )
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(ScheduleZoneChanges { routines, reports })
}
