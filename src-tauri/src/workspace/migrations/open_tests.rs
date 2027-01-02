use super::{restore, restore_with};
use crate::workspace::migrations::tests::{bodies, file, written_since_backup};
use std::fs;
use tempfile::tempdir;

#[test]
fn a_failed_restore_leaves_everything_committed_in_place() {
    let root = tempdir().unwrap();
    let saved = written_since_backup(&root);
    let reason = restore_with(root.path(), &saved, |_, _| Err("no permission".into())).unwrap_err();
    assert_eq!(reason, "no permission");
    assert_eq!(bodies(&file(&root)), ["After"]);

    fs::write(&saved, "not a database").unwrap();
    assert!(restore(root.path(), &saved).is_err());
    assert_eq!(bodies(&file(&root)), ["After"]);
}

#[test]
fn a_damaged_workspace_can_still_be_replaced_by_its_backup() {
    let root = tempdir().unwrap();
    let saved = written_since_backup(&root);
    fs::write(file(&root), "damaged").unwrap();
    let journal = root.path().join("workspace.sqlite3-wal");
    let original_wal = fs::read(&journal).unwrap();
    assert!(restore_with(root.path(), &saved, |_, _| Err("no".into())).is_err());
    assert_eq!(fs::read(&journal).unwrap(), original_wal);
    restore(root.path(), &saved).unwrap();
    assert_eq!(bodies(&file(&root)), ["Earlier"]);
    assert!(fs::read_dir(root.path().join("backups"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("workspace.replaced"))
        .filter(|path| path.as_os_str().to_string_lossy().ends_with(".sqlite3-wal"))
        .any(|path| fs::read(path).unwrap() == original_wal));
}
