use super::*;

pub(super) fn fallback(items: &[Value]) -> String {
    items
        .iter()
        .filter_map(|item| item["body"].as_str())
        .collect::<Vec<_>>()
        .join("\n\n")
}
pub(crate) fn is_report(db: &Connection, request: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM bot_report_batches WHERE request_id=?)",
        [request],
        |r| r.get(0),
    )
    .map_err(err)
}

#[cfg(test)]
pub(super) use crate::workspace::legacy_baseline::today::mark_internal_messages as migrate;
