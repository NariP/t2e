use crate::err;
use rusqlite::{params, Transaction};

use super::Result;

struct Column {
    table: &'static str,
    name: &'static str,
    filter: &'static str,
}

impl Column {
    const fn all(table: &'static str, name: &'static str) -> Self {
        Self {
            table,
            name,
            filter: "",
        }
    }

    fn object(&self, tx: &Transaction, parent: &str, old: &str, new: &str) -> Result<()> {
        self.rename(tx, parent, old, new, false)
    }

    fn array(&self, tx: &Transaction, parent: &str, old: &str, new: &str) -> Result<()> {
        self.rename(tx, parent, old, new, true)
    }

    fn rename(
        &self,
        tx: &Transaction,
        parent: &str,
        old: &str,
        new: &str,
        array: bool,
    ) -> Result<()> {
        let Self {
            table,
            name,
            filter,
        } = self;
        let document = format!("CASE WHEN json_valid(d.{name}) THEN d.{name} ELSE '{{}}' END");
        let keys = if array {
            // json_each returns raw SQL text for scalar strings. Only object
            // elements can own one of the fields.
            format!(
                "SELECT d.rowid,element.fullkey FROM {table} d
                 JOIN json_each({document},?1) element
                 WHERE json_type({document},?1)='array' AND element.type='object'
                   AND json_type(CASE WHEN element.type='object' THEN element.value ELSE '{{}}' END,?2) IS NOT NULL {filter}"
            )
        } else {
            format!(
                "SELECT d.rowid,?1 FROM {table} d
                 WHERE json_type({document},?1 || substr(?2,2)) IS NOT NULL {filter}"
            )
        };
        let field = format!("$.{old}");
        let mut rows = tx.prepare(&keys).map_err(err)?;
        let entries: Vec<(i64, String)> = rows
            .query_map(params![parent, field], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(err)?
            .collect::<rusqlite::Result<_>>()
            .map_err(err)?;
        drop(rows);

        let read = format!(
            "SELECT {name} -> ?2, {name} -> ?3,
                    EXISTS (SELECT key FROM json_each({name},?4)
                            WHERE key IN (?5,?6) GROUP BY key HAVING count(*) > 1)
             FROM {table} WHERE rowid=?1"
        );
        let update = format!(
            "UPDATE {table} SET {name}=json_remove(json_set({name},?3,json({name} -> ?2)),?2)
             WHERE rowid=?1"
        );
        let mut read = tx.prepare(&read).map_err(err)?;
        let mut update = tx.prepare(&update).map_err(err)?;
        for (id, path) in entries {
            let (old_path, new_path) = (format!("{path}.{old}"), format!("{path}.{new}"));
            let (value, existing, duplicate): (String, Option<String>, bool) = read
                .query_row(params![id, old_path, new_path, path, old, new], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })
                .map_err(err)?;
            if duplicate || existing.as_ref().is_some_and(|current| current != &value) {
                return Err(format!(
                    "Conflicting keys in {table}.{name}: {old_path} and {new_path}"
                ));
            }
            // Keep JSON type and precision, including JSON null and integers
            // too large for a JavaScript number.
            update
                .execute(params![id, old_path, new_path])
                .map_err(err)?;
        }
        Ok(())
    }
}

pub(super) fn migrate(tx: &Transaction) -> Result<()> {
    let routines = Column::all("routines", "definition");
    routines.object(tx, "$", "project", "spaceId")?;
    routines.object(tx, "$", "thread", "sessionId")?;
    routines.object(tx, "$.artifactRef", "organization", "org")?;
    routines.object(tx, "$.artifactRef", "project", "projectId")?;

    for flow in [
        Column::all("bot_flows", "body"),
        Column::all("bot_flow_templates", "draft"),
    ] {
        flow.array(tx, "$.steps", "project", "projectId")?;
    }

    Column::all("bot_flows", "body").array(tx, "$.draft.steps", "project", "projectId")?;

    let workflows = Column::all("workflow_runs", "body");
    workflows.object(tx, "$", "thread", "sessionId")?;
    workflows.object(tx, "$", "status", "state")?;
    Column::all("renderer_journal", "metadata").object(tx, "$", "status", "state")?;

    let creative = Column::all("creative_jobs", "input");
    creative.object(tx, "$", "organization", "org")?;
    creative.object(tx, "$", "thread", "sessionId")?;
    Column::all("bot_memory_sections", "data").array(tx, "$.lessons", "source", "origin")?;

    let sharing = Column {
        table: "tickets",
        name: "payload",
        filter: "AND d.kind='artifact.share'",
    };
    sharing.object(tx, "$.context", "organization", "org")?;
    sharing.object(tx, "$.context", "project", "projectId")?;
    sharing.array(tx, "$.grants", "organization", "org")?;
    sharing.array(tx, "$.grants", "project", "projectId")?;
    Column {
        table: "tickets",
        name: "payload",
        filter: "AND d.kind='creative.generate'",
    }
    .object(tx, "$.key", "organization", "org")?;
    Ok(())
}
