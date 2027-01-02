use super::renderer_files::conversation_media;
use crate::language::Language;
use crate::workspace::model::{database, new_thread};
use rusqlite::params;
use std::fs;

#[test]
fn media_opens_from_any_absolute_path_and_relative_paths_from_the_conversation_folders() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let db = database(root).unwrap();
    let project = root.join("project");
    fs::create_dir(&project).unwrap();
    for (id, kind, path) in [
        ("p", "project", Some(project.to_str().unwrap())),
        ("b", "bot", None),
    ] {
        db.execute(
            "INSERT INTO spaces(id,kind,name,org,path) VALUES(?,?,?,'shared',?)",
            params![id, kind, id, path],
        )
        .unwrap();
    }
    let mine = new_thread(&db, "b", "video").unwrap();
    let other = new_thread(&db, "b", "other").unwrap();
    let work = new_thread(&db, "p", "work").unwrap();
    let mut files = vec![];
    for id in [&mine, &other] {
        let home = root.join("agent-home").join(id).join("cuts");
        fs::create_dir_all(&home).unwrap();
        for name in ["clip.mp4", "notes.md"] {
            fs::write(home.join(name), id).unwrap();
        }
        files.push(home);
    }
    fs::write(project.join("card.png"), "card").unwrap();
    fs::write(root.join("private.png"), "private").unwrap();
    std::os::unix::fs::symlink(root.join("private.png"), files[0].join("link.png")).unwrap();
    let open = |space: &str, thread: Option<&str>, path: &std::path::Path| {
        conversation_media(root, space, thread, path.to_str().unwrap())
    };
    let (bytes, mime) = open("b", Some(&mine), &files[0].join("clip.mp4")).unwrap();
    assert_eq!((bytes, mime), (mine.clone().into_bytes(), "video/mp4"));
    assert!(open("p", Some(&work), &project.join("card.png")).is_ok());
    assert!(open("p", None, &project.join("card.png")).is_ok());
    assert!(open("p", None, std::path::Path::new("card.png")).is_ok());
    for (space, thread, path) in [
        ("b", Some(mine.as_str()), files[1].join("clip.mp4")),
        ("b", Some(&mine), files[0].join("link.png")),
        ("b", Some(&mine), files[0].join("../../../private.png")),
        ("b", Some(&mine), root.join("private.png")),
        ("p", Some(&mine), files[0].join("clip.mp4")),
        ("b", None, files[0].join("clip.mp4")),
        ("b", Some("../agent-home"), files[0].join("clip.mp4")),
    ] {
        assert!(open(space, thread, &path).is_ok(), "{space} {path:?}");
    }
    assert_eq!(
        open("b", Some(&mine), &files[0].join("notes.md")).unwrap_err(),
        "Open this file in Finder."
    );
    let profile = crate::profile::ProfileRoot(root.to_path_buf());
    profile
        .write("onboarding", &serde_json::json!({"language": "ko"}))
        .unwrap();
    assert_eq!(
        open("b", Some(&mine), &files[0].join("notes.md")).unwrap_err(),
        "이 파일은 Finder에서 열어 주세요."
    );
    std::os::unix::fs::symlink(&project, root.join("agent-home").join(&mine).join("shared"))
        .unwrap();
    for (path, body) in [("shared/card.png", "card"), ("cuts/link.png", "private")] {
        let opened = open("b", Some(&mine), std::path::Path::new(path));
        assert_eq!(opened.map(|v| v.0), Ok(body.as_bytes().to_vec()), "{path}");
    }
    let made = std::path::Path::new("out/sheet.png");
    fs::create_dir(project.join("out")).unwrap();
    fs::write(project.join(made), "sheet").unwrap();
    assert!(open("b", Some(&mine), made).is_err());
    db.execute(
        "INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES('r',?,?,'draw')",
        params![mine, work],
    )
    .unwrap();
    assert_eq!(open("b", Some(&mine), made).unwrap().0, b"sheet");
    assert!(open("b", Some(&mine), &project.join(made)).is_ok());
    assert!(open("b", Some(&other), made).is_err());
    db.execute("UPDATE spaces SET org='else' WHERE id='p'", [])
        .unwrap();
    assert!(open("b", Some(&mine), made).is_err());
    fs::remove_file(files[0].join("clip.mp4")).unwrap();
    assert_eq!(
        open("b", Some(&mine), &files[0].join("clip.mp4")).unwrap_err(),
        "파일이 지워졌어요."
    );
    profile
        .write("onboarding", &serde_json::json!({"language": "en"}))
        .unwrap();
    assert_eq!(
        open("b", Some(&mine), &files[0].join("clip.mp4")).unwrap_err(),
        "The file was deleted."
    );
}

#[test]
fn a_download_keeps_its_name_and_numbers_a_copy_that_already_exists() {
    let dir = tempfile::tempdir().unwrap();
    let save = |name: &str, bytes: &[u8], language| {
        super::renderer_files::save_download(dir.path(), name, bytes, language)
    };
    let first = save("shot.png", b"one", Language::English).unwrap();
    let second = save("shot.png", b"two", Language::English).unwrap();
    let nested = save("../../escape.png", b"three", Language::English).unwrap();
    assert_eq!(
        save("..", b"four", Language::English).unwrap_err(),
        "Check the file name."
    );
    assert_eq!(
        save("..", b"four", Language::Korean).unwrap_err(),
        "파일 이름을 확인해 주세요."
    );

    assert_eq!(first, dir.path().join("shot.png"));
    assert_eq!(second, dir.path().join("shot (1).png"));
    assert_eq!(nested, dir.path().join("escape.png"));
    assert_eq!(fs::read(&first).unwrap(), b"one");
    assert_eq!(fs::read(&second).unwrap(), b"two");
}

#[test]
fn a_file_from_a_folded_work_folder_opens_from_its_kept_copy() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    database(root).unwrap();
    let kept = root.join("worktrees").join("abc.kept");
    fs::create_dir_all(kept.join("out")).unwrap();
    fs::write(kept.join("out/shot.png"), "kept").unwrap();
    fs::write(root.join("private.png"), "private").unwrap();
    std::os::unix::fs::symlink(root.join("private.png"), kept.join("out/link.png")).unwrap();
    let open = |name: &str| {
        let gone = root.join("worktrees/abc/out").join(name);
        conversation_media(root, "p", None, gone.to_str().unwrap())
    };
    assert_eq!(open("shot.png").unwrap(), (b"kept".to_vec(), "image/png"));
    assert!(open("link.png").is_err());
    assert!(open("missing.png").is_err());
}
