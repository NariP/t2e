use super::*;
use std::fs::OpenOptions;

fn open(dir: &std::path::Path) -> File {
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("held.lock"))
        .unwrap()
}

#[test]
fn a_lock_is_free_as_soon_as_its_holder_lets_go_even_while_a_child_still_has_the_handle() {
    let dir = tempfile::tempdir().unwrap();
    let held = FileLock::try_exclusive(open(dir.path())).unwrap();
    let inherited_by_a_starting_child = held.try_clone().unwrap();
    assert!(FileLock::try_exclusive(open(dir.path())).is_err());
    drop(held);
    assert!(!is_held(&open(dir.path())).unwrap());
    drop(FileLock::try_exclusive(open(dir.path())).unwrap());
    drop(inherited_by_a_starting_child);
}

#[test]
fn a_shared_lock_is_released_the_same_way() {
    let dir = tempfile::tempdir().unwrap();
    let reader = FileLock::shared(open(dir.path())).unwrap();
    let other = FileLock::try_shared(open(dir.path())).unwrap();
    let inherited_by_a_starting_child = reader.try_clone().unwrap();
    assert!(is_held(&open(dir.path())).unwrap());
    drop((reader, other));
    drop(FileLock::try_exclusive(open(dir.path())).unwrap());
    drop(inherited_by_a_starting_child);
}

#[test]
fn looking_whether_a_lock_is_held_does_not_leave_it_held() {
    let dir = tempfile::tempdir().unwrap();
    let probe = open(dir.path());
    let inherited_by_a_starting_child = probe.try_clone().unwrap();
    assert!(!is_held(&probe).unwrap());
    drop(FileLock::try_exclusive(open(dir.path())).unwrap());
    let held = FileLock::try_exclusive(open(dir.path())).unwrap();
    assert!(is_held(&probe).unwrap());
    drop((held, inherited_by_a_starting_child));
}
