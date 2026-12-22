use super::*;
use tempfile::tempdir;

fn site() -> (tempfile::TempDir, Sites, String) {
    let dir = tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("docs/css")).unwrap();
    std::fs::write(root.join("docs/index.html"), "<p>hi</p>").unwrap();
    std::fs::write(root.join("docs/app.js"), "window.ran = 1").unwrap();
    std::fs::write(root.join("docs/css/site.css"), "p{}").unwrap();
    std::fs::write(root.join("data.json"), "{}").unwrap();
    let sites = Sites::new();
    let token = sites.open(root, &root.join("docs"));
    (dir, sites, token)
}

#[test]
fn a_page_address_serves_the_files_of_its_folder_with_their_types() {
    let (_dir, sites, token) = site();
    let page = sites.serve(&token, "/docs/index.html", None);
    assert_eq!((page.status, page.mime), (200, "text/html; charset=utf-8"));
    assert_eq!(page.body, b"<p>hi</p>");
    assert_eq!(
        sites.serve(&token, "/docs/app.js", None).mime,
        "text/javascript; charset=utf-8"
    );
    assert_eq!(
        sites.serve(&token, "/docs/css/site.css", None).mime,
        "text/css; charset=utf-8"
    );
    assert_eq!(
        sites.serve(&token, "/data.json", None).mime,
        "application/json"
    );
    assert_eq!(sites.serve(&token, "/docs/", None).body, b"<p>hi</p>");
    assert_eq!(sites.serve(&token, "/docs/missing.js", None).status, 404);
    assert_eq!(sites.serve("unknown", "/docs/index.html", None).status, 404);
}

#[test]
fn a_root_path_is_found_in_the_conversation_folder_and_then_beside_the_page() {
    let (dir, sites, token) = site();
    assert_eq!(
        sites.serve(&token, "/app.js", None).body,
        b"window.ran = 1",
        "a built page asks for /app.js and means the file next to it"
    );
    std::fs::write(dir.path().join("app.js"), "root").unwrap();
    assert_eq!(sites.serve(&token, "/app.js", None).body, b"root");
}

#[test]
fn an_address_cannot_climb_out_of_its_folder() {
    let outer = tempdir().unwrap();
    std::fs::write(outer.path().join("secret.txt"), "x").unwrap();
    let root = outer.path().join("project");
    std::fs::create_dir_all(root.join("a")).unwrap();
    std::fs::write(root.join("index.html"), "").unwrap();
    let sites = Sites::new();
    let token = sites.open(&root, &root);
    for path in ["/../secret.txt", "/a/../../secret.txt", "/a/.."] {
        assert_eq!(sites.serve(&token, path, None).status, 404, "{path}");
    }
}

#[test]
fn media_is_served_in_the_requested_span() {
    let dir = tempdir().unwrap();
    std::fs::write(dir.path().join("clip.mp4"), b"0123456789").unwrap();
    let sites = Sites::new();
    let token = sites.open(dir.path(), dir.path());
    let get = |range| sites.serve(&token, "/clip.mp4", Some(range));
    let part = get("bytes=2-5");
    assert_eq!(
        (part.status, part.body.as_slice(), part.range.as_deref()),
        (206, &b"2345"[..], Some("bytes 2-5/10"))
    );
    assert_eq!(get("bytes=8-").range.as_deref(), Some("bytes 8-9/10"));
    assert_eq!(get("bytes=-3").body, b"789");
    assert_eq!(get("bytes=4-400").range.as_deref(), Some("bytes 4-9/10"));
    let beyond = get("bytes=20-");
    assert_eq!(
        (beyond.status, beyond.range.as_deref()),
        (416, Some("bytes */10"))
    );
    let whole = get("lines=1-2");
    assert_eq!((whole.status, whole.body.len()), (200, 10));
    assert_eq!(sites.serve(&token, "/clip.mp4", None).mime, "video/mp4");
}

#[test]
fn an_open_ended_span_of_a_large_file_comes_in_pieces() {
    let dir = tempdir().unwrap();
    let total = PIECE + 10;
    std::fs::write(dir.path().join("long.mp4"), vec![7u8; total as usize]).unwrap();
    let sites = Sites::new();
    let token = sites.open(dir.path(), dir.path());
    let first = sites.serve(&token, "/long.mp4", Some("bytes=0-"));
    assert_eq!(first.body.len() as u64, PIECE);
    assert_eq!(
        first.range,
        Some(format!("bytes 0-{}/{total}", PIECE - 1)),
        "the player asks again for the rest"
    );
}

#[test]
fn a_folder_keeps_its_address_and_the_oldest_address_expires() {
    let dir = tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), "").unwrap();
    let sites = Sites::new();
    let first = sites.open(dir.path(), dir.path());
    assert_eq!(first.len(), 32, "128 random bits, not guessable");
    assert_eq!(sites.open(dir.path(), dir.path()), first);
    assert_eq!(sites.serve(&first, "/index.html", None).status, 200);
    for n in 0..KEPT {
        sites.open(dir.path(), &dir.path().join(n.to_string()));
    }
    assert_eq!(sites.serve(&first, "/index.html", None).status, 404);
}

#[test]
fn a_page_link_escapes_its_path_and_the_app_answers_it() {
    let dir = tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("my docs")).unwrap();
    std::fs::write(dir.path().join("my docs/표 #1.html"), "ok").unwrap();
    let token = SITES.open(dir.path(), &dir.path().join("my docs"));
    let path = path_of(Path::new("my docs/표 #1.html"));
    assert_eq!(path, "my%20docs/%ED%91%9C%20%231.html");
    let url = address(&token, &path);
    assert_eq!(url, format!("t2e-page://{token}/{path}"));
    let request = tauri::http::Request::builder()
        .uri(&url)
        .body(Vec::new())
        .unwrap();
    assert_eq!(
        answer("browser-tab", &request).status(),
        404,
        "a website open in a browser tab cannot ask for project files"
    );
    let response = answer("main", &request);
    assert_eq!(response.status(), 200);
    assert_eq!(response.body(), b"ok");
    assert_eq!(
        response.headers()["content-type"],
        "text/html; charset=utf-8"
    );
    assert_eq!(response.headers()["cache-control"], "no-store");
    assert!(is_address(&url::Url::parse(&url).unwrap()));
    assert!(!is_address(
        &url::Url::parse("https://example.test/").unwrap()
    ));
}
