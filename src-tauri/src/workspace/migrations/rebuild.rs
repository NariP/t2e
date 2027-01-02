use super::Result;
use crate::err;
use rusqlite::Transaction;

struct Object {
    kind: String,
    name: String,
    table: String,
    sql: String,
}

fn objects(tx: &Transaction) -> Result<Vec<Object>> {
    tx.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE type<>'table' AND sql IS NOT NULL ORDER BY rowid")
        .map_err(err)?
        .query_map([], |row| {
            Ok(Object {
                kind: row.get(0)?,
                name: row.get(1)?,
                table: row.get(2)?,
                sql: row.get(3)?,
            })
        })
        .map_err(err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(err)
}

fn readers(objects: Vec<Object>, table: &str) -> Vec<Object> {
    let mut names = vec![table.to_lowercase()];
    let (mut found, mut rest): (Vec<_>, Vec<_>) =
        (vec![], objects.into_iter().enumerate().collect());
    loop {
        let (hit, miss): (Vec<_>, Vec<_>) = rest.into_iter().partition(|(_, object)| {
            let sql = object.sql.to_lowercase();
            names.iter().any(|name| sql.contains(name.as_str()))
        });
        rest = miss;
        if hit.is_empty() {
            found.sort_by_key(|(at, _)| *at);
            return found.into_iter().map(|(_, object)| object).collect();
        }
        names.extend(
            hit.iter()
                .filter(|(_, object)| object.kind == "view")
                .map(|(_, object)| object.name.to_lowercase()),
        );
        found.extend(hit);
    }
}

fn rows(tx: &Transaction, table: &str) -> Result<i64> {
    tx.query_row(&format!("SELECT count(*) FROM \"{table}\""), [], |row| {
        row.get(0)
    })
    .map_err(err)
}

fn watched_columns(trigger: &str) -> Vec<String> {
    let words = trigger.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = words.to_ascii_lowercase();
    let Some(start) = lower.find(" update of ").map(|at| at + " update of ".len()) else {
        return vec![];
    };
    let end = lower[start..]
        .find(" on ")
        .map_or(words.len(), |at| start + at);
    words[start..end]
        .split(',')
        .map(|name| name.trim().trim_matches(['"', '`', '[', ']']).to_owned())
        .collect()
}

fn has_column(columns: &[String], name: &str) -> bool {
    ["rowid", "oid", "_rowid_"]
        .into_iter()
        .chain(columns.iter().map(String::as_str))
        .any(|column| column.eq_ignore_ascii_case(name))
}

fn unsupported(reason: &str) -> bool {
    reason.contains("because it is a view") || reason.contains("no such column: rowid")
}

fn check_triggers(tx: &Transaction, attached: &[Object]) -> Result<()> {
    for trigger in attached.iter().filter(|object| object.kind == "trigger") {
        let table = &trigger.table;
        let columns: Vec<String> = tx
            .prepare("SELECT name FROM pragma_table_info(?)")
            .map_err(err)?
            .query_map([table], |row| row.get(0))
            .map_err(err)?
            .collect::<rusqlite::Result<_>>()
            .map_err(err)?;
        let unchanged: Vec<String> = columns
            .iter()
            .map(|column| format!("\"{column}\"=\"{column}\""))
            .collect();
        if let Some(column) = watched_columns(&trigger.sql)
            .into_iter()
            .find(|name| !has_column(&columns, name))
        {
            return Err(format!(
                "The trigger {} watches {table}.{column}, which is gone.",
                trigger.name
            ));
        }
        for sql in [
            format!("INSERT INTO \"{table}\" DEFAULT VALUES"),
            format!("UPDATE \"{table}\" SET rowid=rowid"),
            format!("UPDATE \"{table}\" SET {}", unchanged.join(",")),
            format!("DELETE FROM \"{table}\""),
        ] {
            match tx.prepare(&sql) {
                Err(e) if !unsupported(&e.to_string()) => {
                    return Err(format!("A trigger on {table} no longer fits: {e}"));
                }
                _ => (),
            }
        }
    }
    Ok(())
}

pub fn rebuild(
    tx: &Transaction,
    table: &str,
    definition: &str,
    columns: &[(&str, &str)],
) -> Result<()> {
    let (indexes, others): (Vec<_>, Vec<_>) = objects(tx)?
        .into_iter()
        .partition(|object| object.kind == "index");
    let attached = readers(others, table);
    for kind in ["trigger", "view"] {
        for object in attached.iter().filter(|object| object.kind == kind) {
            tx.execute_batch(&format!("DROP {kind} \"{}\"", object.name))
                .map_err(err)?;
        }
    }
    let names: Vec<&str> = columns.iter().map(|(name, _)| *name).collect();
    let values: Vec<&str> = columns.iter().map(|(_, value)| *value).collect();
    let before = rows(tx, table)?;
    tx.execute_batch(&format!(
        "CREATE TABLE \"new_{table}\" {definition};
         INSERT INTO \"new_{table}\"({}) SELECT {} FROM \"{table}\";",
        names.join(","),
        values.join(",")
    ))
    .map_err(err)?;
    let after = rows(tx, &format!("new_{table}"))?;
    if before != after {
        return Err(format!("{table}: {before} rows became {after}."));
    }
    tx.execute_batch(&format!(
        "DROP TABLE \"{table}\"; ALTER TABLE \"new_{table}\" RENAME TO \"{table}\";"
    ))
    .map_err(err)?;
    let own = indexes
        .iter()
        .filter(|index| index.table.eq_ignore_ascii_case(table));
    for object in own.chain(&attached) {
        tx.execute_batch(&object.sql).map_err(err)?;
    }
    for view in attached.iter().filter(|object| object.kind == "view") {
        tx.prepare(&format!("SELECT * FROM \"{}\"", view.name))
            .map_err(|e| format!("The view {} no longer fits {table}: {e}", view.name))?;
    }
    check_triggers(tx, &attached)
}
