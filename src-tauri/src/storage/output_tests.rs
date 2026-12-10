use super::outputs::*;
use std::{fs, path::PathBuf};
use tempfile::tempdir;
#[test]
fn only_visible_project_results_are_scanned_and_symlinks_cannot_escape() {
    let fixture = tempdir().unwrap();
    let project = fixture.path().canonicalize().unwrap();
    let outside = tempdir().unwrap();
    for name in ["x.png", "notes.txt", "unrelated.rs"] {
        fs::write(project.as_path().join(name), b"abc").unwrap();
    }
    for name in [".git", "node_modules", "target", "dist"] {
        fs::create_dir(project.as_path().join(name)).unwrap();
        fs::write(project.as_path().join(name).join("buried.png"), "skip").unwrap();
    }
    let foreign = outside.path().join("photo.jpg");
    fs::write(&foreign, b"secret").unwrap();
    std::os::unix::fs::symlink(&foreign, project.as_path().join("link.jpg")).unwrap();
    let list = outputs(project.as_path()).unwrap();
    assert_eq!(list.len(), 2);
    let image = list.iter().find(|o| o.name == "x.png").unwrap();
    assert_eq!(read_chunk(project.as_path(), image, 0).unwrap(), b"abc");
    let mut bad = image.clone();
    bad.name = "link.jpg".into();
    assert!(read_chunk(project.as_path(), &bad, 0).is_err());
    bad.name = "../outside.jpg".into();
    assert!(read_chunk(project.as_path(), &bad, 0).is_err());
    assert!(read_chunk(
        project.as_path(),
        list.iter().find(|o| o.name == "notes.txt").unwrap(),
        0
    )
    .is_err());
}
#[test]
fn modified_result_cannot_be_revealed_or_trashed_from_old_confirmation() {
    let fixture = tempdir().unwrap();
    let project = fixture.path().canonicalize().unwrap();
    let path = project.as_path().join("target.png");
    fs::write(&path, b"original").unwrap();
    let file = outputs(project.as_path()).unwrap().pop().unwrap();
    let retained: PathBuf = checked_path(project.as_path(), &file).unwrap();
    assert_eq!(retained, path);
    fs::write(&path, b"changed").unwrap();
    assert!(checked_path(project.as_path(), &file).is_err());
    assert_eq!(fs::read(path).unwrap(), b"changed");
}
