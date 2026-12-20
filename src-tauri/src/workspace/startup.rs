use crate::err;
use rusqlite::Connection;

type Result<T> = std::result::Result<T, String>;

pub(crate) fn run(db: &Connection) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO spaces(id,kind,name,org) VALUES('today','today','Today','')",
        [],
    )
    .map_err(err)?;
    super::legacy_baseline::workspace::expired_approvals(db)?;
    db.execute(
        "DELETE FROM restart_resumes WHERE created_at < unixepoch()-30*86400",
        [],
    )
    .map_err(err)?;
    crate::onboarding::profiles::ensure_defaults(db)?;
    let retention = crate::organizations::run_records::pending_retention(db)?;
    crate::organizations::run_records::prune_due(db, retention)?;
    crate::jobs::start(db)?;
    crate::inbox::model::watches::migrate(db)?;
    crate::remote::preference::start(db)
}
