use crate::err;
use rusqlite::Connection;

type Result<T> = std::result::Result<T, String>;

pub(crate) fn run(db: &Connection) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO spaces(id,kind,name,org) VALUES('today','today','Today','')",
        [],
    )
    .map_err(err)?;
    db.execute(
        "UPDATE spaces SET name=?1 WHERE id='overlay' AND kind='overlay' AND name<>?1",
        [super::model::OVERLAY_NAME],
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

#[test]
fn updates_the_existing_overlay_display_name() {
    let (_dir, mut db) = crate::test_support::profile_database();
    let session = crate::test_support::conversation(&mut db, "overlay", "Previous request");
    db.execute("UPDATE spaces SET name='Overlay' WHERE id='overlay'", [])
        .unwrap();

    run(&db).unwrap();

    let space: (String, String, String) = db
        .query_row(
            "SELECT s.id,s.kind,s.name FROM spaces s JOIN threads t ON t.space_id=s.id WHERE t.id=?",
            [&session],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        space,
        ("overlay".into(), "overlay".into(), "Tii Overlay".into())
    );
}
