use super::*;
use aes::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyIvInit};
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use std::cell::Cell;

const NOW: i64 = 1_800_000_000;
const PASSWORD: &[u8] = b"synthetic-safe-storage";

fn chrome_time(unix: i64) -> i64 {
    (unix + 11_644_473_600) * 1_000_000
}

struct Keys {
    password: Option<Vec<u8>>,
    calls: Cell<usize>,
}
impl Keys {
    fn new(password: &[u8]) -> Self {
        Self {
            password: Some(password.to_vec()),
            calls: Cell::new(0),
        }
    }
    fn denied() -> Self {
        Self {
            password: None,
            calls: Cell::new(0),
        }
    }
}
impl SafeStorage for Keys {
    fn password(&self) -> Result<Zeroizing<Vec<u8>>> {
        self.calls.set(self.calls.get() + 1);
        self.password
            .clone()
            .map(Zeroizing::new)
            .ok_or_else(|| "denied".into())
    }
}

#[derive(Default)]
struct Memory {
    cookies: Vec<Cookie>,
    reject_nameless: bool,
    drop_http_only_for: Option<&'static str>,
}
impl CookieStore for Memory {
    fn accepts(&self, cookie: &Cookie) -> bool {
        !(self.reject_nameless && cookie.name.is_empty())
    }
    fn snapshot(&mut self) -> Result<Vec<Cookie>> {
        Ok(self.cookies.clone())
    }
    fn set(&mut self, cookie: &Cookie) -> Result<()> {
        self.cookies.retain(|c| c.identity() != cookie.identity());
        let mut saved = cookie.clone();
        if self.drop_http_only_for == Some(&*cookie.value) {
            saved.http_only = false;
        }
        self.cookies.push(saved);
        Ok(())
    }
    fn delete(&mut self, cookie: &Cookie) -> Result<()> {
        self.cookies.retain(|c| c.identity() != cookie.identity());
        Ok(())
    }
}

fn encrypt(password: &[u8], host: &str, version: i64, value: &str) -> Vec<u8> {
    let mut key = [0u8; 16];
    pbkdf2::pbkdf2_hmac::<sha1::Sha1>(password, b"saltysalt", 1003, &mut key);
    let mut plain = if version >= 24 {
        Sha256::digest(host.as_bytes()).to_vec()
    } else {
        Vec::new()
    };
    plain.extend(value.as_bytes());
    let mut out = b"v10".to_vec();
    out.extend(
        cbc::Encryptor::<aes::Aes128>::new((&key).into(), (&[0x20u8; 16]).into())
            .encrypt_padded_vec_mut::<Pkcs7>(&plain),
    );
    out
}

struct Row<'a> {
    host: &'a str,
    name: &'a str,
    value: &'a str,
    encrypted: Vec<u8>,
    path: &'a str,
    expires: Option<i64>,
    secure: bool,
    http_only: bool,
    same_site: i64,
    partition: &'a str,
}
fn row<'a>(host: &'a str, name: &'a str) -> Row<'a> {
    Row {
        host,
        name,
        value: "",
        encrypted: Vec::new(),
        path: "/",
        expires: None,
        secure: false,
        http_only: false,
        same_site: -1,
        partition: "",
    }
}

fn chrome_folder(profiles: &[(&str, &str, &str)]) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let mut cache = serde_json::Map::new();
    for (id, name, email) in profiles {
        cache.insert(
            (*id).into(),
            serde_json::json!({"name": name, "user_name": email}),
        );
        std::fs::create_dir_all(dir.path().join(id)).unwrap();
    }
    std::fs::write(
        dir.path().join("Local State"),
        serde_json::json!({"profile": {"info_cache": cache}}).to_string(),
    )
    .unwrap();
    dir
}

fn cookie_db(path: &Path, version: i64, modern: bool, rows: &[Row]) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let db = Connection::open(path).unwrap();
    db.execute_batch(
        "CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);",
    )
    .unwrap();
    db.execute(
        "INSERT INTO meta VALUES('version', ?1)",
        [version.to_string()],
    )
    .unwrap();
    let partition = if modern {
        "top_frame_site_key TEXT NOT NULL,"
    } else {
        ""
    };
    db.execute_batch(&format!(
        "CREATE TABLE cookies(creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, {partition} name TEXT NOT NULL, value TEXT NOT NULL, encrypted_value BLOB NOT NULL, path TEXT NOT NULL, expires_utc INTEGER NOT NULL, is_secure INTEGER NOT NULL, is_httponly INTEGER NOT NULL, last_access_utc INTEGER NOT NULL, has_expires INTEGER NOT NULL, is_persistent INTEGER NOT NULL, priority INTEGER NOT NULL, samesite INTEGER NOT NULL, source_scheme INTEGER NOT NULL, source_port INTEGER NOT NULL, last_update_utc INTEGER NOT NULL);"
    ))
    .unwrap();
    for r in rows {
        let expires = r.expires.map(chrome_time).unwrap_or(0);
        let persistent = r.expires.is_some() as i64;
        if modern {
            db.execute(
                "INSERT INTO cookies VALUES(0,?1,?2,?3,?4,?5,?6,?7,?8,?9,0,?10,?10,1,?11,2,443,0)",
                rusqlite::params![
                    r.host,
                    r.partition,
                    r.name,
                    r.value,
                    r.encrypted,
                    r.path,
                    expires,
                    r.secure,
                    r.http_only,
                    persistent,
                    r.same_site
                ],
            )
            .unwrap();
        } else {
            db.execute(
                "INSERT INTO cookies VALUES(0,?1,?2,?3,?4,?5,?6,?7,?8,0,?9,?9,1,?10,2,443,0)",
                rusqlite::params![
                    r.host,
                    r.name,
                    r.value,
                    r.encrypted,
                    r.path,
                    expires,
                    r.secure,
                    r.http_only,
                    persistent,
                    r.same_site
                ],
            )
            .unwrap();
        }
    }
}

fn app_profile() -> (tempfile::TempDir, ProfileRoot) {
    let dir = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(dir.path().join("t2e-profile")).unwrap();
    (dir, root)
}

fn modern_profile(chrome: &Path, id: &str) {
    let mut session = row(".example.test", "sessionid");
    session.encrypted = encrypt(PASSWORD, ".example.test", 24, "fixture-session");
    session.expires = Some(NOW + 3600);
    session.secure = true;
    session.http_only = true;
    session.same_site = 1;
    let mut plain = row("app.other.test", "theme");
    plain.value = "dark";
    plain.path = "/settings";
    plain.same_site = 2;
    let mut expired = row(".example.test", "old");
    expired.value = "stale";
    expired.expires = Some(NOW - 10);
    let mut partitioned = row(".widget.test", "embed");
    partitioned.value = "third-party";
    partitioned.partition = "https://example.test";
    cookie_db(
        &chrome.join(id).join("Network/Cookies"),
        24,
        true,
        &[session, plain, expired, partitioned],
    );
}

#[test]
fn f07_05_profiles_offer_only_chrome_user_profiles_with_name_and_account() {
    let chrome = chrome_folder(&[
        ("Profile 2", "Work", "work@example.test"),
        ("Default", "Person", ""),
        ("System Profile", "System", ""),
        ("Guest Profile", "Guest", ""),
        ("Profile x", "Broken", ""),
    ]);
    let rows = profiles(chrome.path()).unwrap();
    assert_eq!(
        rows,
        vec![
            Profile {
                id: "Default".into(),
                label: "Person · Default".into()
            },
            Profile {
                id: "Profile 2".into(),
                label: "Work · work@example.test".into()
            },
        ]
    );
    assert!(profiles(&chrome.path().join("missing")).is_err());
    for id in ["Default", "Profile 12"] {
        assert!(valid_profile(id), "{id}");
    }
    for id in [
        "../Default",
        "Profile ../x",
        "/tmp",
        "Profile ",
        "Profile 2/x",
        "",
    ] {
        assert!(!valid_profile(id), "{id}");
    }
}

#[test]
fn f07_05_import_copies_every_site_with_scope_flags_and_expiry_into_one_organization() {
    let chrome = chrome_folder(&[("Default", "Person", "")]);
    modern_profile(chrome.path(), "Default");
    let (_dir, app) = app_profile();
    let keys = Keys::new(PASSWORD);
    let mut store = Memory::default();
    let mut unrelated = Cookie::plain("other.test", "keep", "existing");
    unrelated.http_only = true;
    store.cookies.push(unrelated.clone());

    let result = import(
        chrome.path(),
        &app,
        "org-a",
        "Default",
        NOW,
        &keys,
        &mut store,
    )
    .unwrap();
    assert_eq!(
        result,
        Imported {
            imported: 2,
            sites: 2,
            skipped: 2
        }
    );
    assert_eq!(keys.calls.get(), 1);
    let find = |name: &str| store.cookies.iter().find(|c| c.name == name).unwrap();
    let session = find("sessionid");
    assert_eq!(session.domain, ".example.test");
    assert_eq!(&*session.value, "fixture-session");
    assert_eq!(session.expires, Some(NOW + 3600));
    assert!(session.secure && session.http_only);
    assert_eq!(session.same_site, Some(SameSite::Lax));
    let theme = find("theme");
    assert_eq!(theme.domain, "app.other.test");
    assert_eq!(theme.path, "/settings");
    assert_eq!(theme.expires, None);
    assert!(!theme.secure && !theme.http_only);
    assert_eq!(theme.same_site, Some(SameSite::Strict));
    assert!(store
        .cookies
        .iter()
        .all(|c| c.name != "old" && c.name != "embed"));
    assert!(store
        .cookies
        .iter()
        .any(|c| c.identity() == unrelated.identity()));
    assert_eq!(remembered(&app, "org-a").as_deref(), Some("Default"));
    assert_eq!(remembered(&app, "org-b"), None);
}

#[test]
fn f07_05_older_cookie_layouts_import_and_plain_values_never_ask_the_keychain() {
    let chrome = chrome_folder(&[("Profile 3", "Old", "")]);
    let mut encrypted = row(".old.test", "sid");
    encrypted.encrypted = encrypt(PASSWORD, ".old.test", 23, "legacy-value");
    let mut plain = row(".old.test", "lang");
    plain.value = "ko";
    cookie_db(
        &chrome.path().join("Profile 3/Cookies"),
        23,
        false,
        &[encrypted, plain],
    );
    let (_dir, app) = app_profile();
    let keys = Keys::new(PASSWORD);
    let mut store = Memory::default();
    let result = import(
        chrome.path(),
        &app,
        "org-a",
        "Profile 3",
        NOW,
        &keys,
        &mut store,
    )
    .unwrap();
    assert_eq!(result.imported, 2);
    assert_eq!(result.sites, 1);
    assert_eq!(
        &*store
            .cookies
            .iter()
            .find(|c| c.name == "sid")
            .unwrap()
            .value,
        "legacy-value"
    );

    let only_plain = chrome_folder(&[("Default", "Plain", "")]);
    let mut lang = row(".plain.test", "lang");
    lang.value = "en";
    cookie_db(
        &only_plain.path().join("Default/Network/Cookies"),
        24,
        true,
        &[lang],
    );
    let keys = Keys::denied();
    let mut store = Memory::default();
    import(
        only_plain.path(),
        &app,
        "org-a",
        "Default",
        NOW,
        &keys,
        &mut store,
    )
    .unwrap();
    assert_eq!(keys.calls.get(), 0);
    assert_eq!(store.cookies.len(), 1);
}

#[test]
fn f07_05_refused_batches_write_nothing_and_remember_nothing() {
    let (_dir, app) = app_profile();
    let before = Cookie::plain(".example.test", "sessionid", "previous");
    let run = |chrome: &Path, profile: &str, keys: &Keys| {
        let mut store = Memory::default();
        store.cookies.push(before.clone());
        let outcome = import(chrome, &app, "org-a", profile, NOW, keys, &mut store);
        assert_eq!(store.cookies.len(), 1);
        assert_eq!(&*store.cookies[0].value, "previous");
        outcome
    };
    let single = |cookie: Row| {
        let chrome = chrome_folder(&[("Default", "Person", "")]);
        cookie_db(
            &chrome.path().join("Default/Network/Cookies"),
            24,
            true,
            &[cookie],
        );
        chrome
    };

    let mut unsupported = row(".example.test", "sessionid");
    unsupported.encrypted = b"v20unsupported".to_vec();
    let chrome = single(unsupported);
    let keys = Keys::new(PASSWORD);
    assert!(run(chrome.path(), "Default", &keys).is_err());
    assert_eq!(
        keys.calls.get(),
        0,
        "unsupported formats are refused before the keychain"
    );

    let mut wrong_site = row(".example.test", "sessionid");
    wrong_site.encrypted = encrypt(PASSWORD, ".attacker.test", 24, "moved");
    let chrome = single(wrong_site);
    assert!(run(chrome.path(), "Default", &Keys::new(PASSWORD)).is_err());

    let mut encrypted = row(".example.test", "sessionid");
    encrypted.encrypted = encrypt(PASSWORD, ".example.test", 24, "value");
    let chrome = single(encrypted);
    assert!(run(chrome.path(), "Default", &Keys::new(b"another-password")).is_err());
    assert!(run(chrome.path(), "Default", &Keys::denied()).is_err());
    assert!(run(chrome.path(), "Profile 9", &Keys::new(PASSWORD)).is_err());
    assert!(run(chrome.path(), "../Default", &Keys::new(PASSWORD)).is_err());

    let mut gone = row(".example.test", "gone");
    gone.value = "x";
    gone.expires = Some(NOW - 1);
    let chrome = single(gone);
    assert!(run(chrome.path(), "Default", &Keys::new(PASSWORD)).is_err());

    let chrome = chrome_folder(&[("Default", "Person", "")]);
    let mut first = row(".example.test", "dup");
    first.value = "1";
    let mut second = row(".example.test", "dup");
    second.value = "2";
    cookie_db(
        &chrome.path().join("Default/Network/Cookies"),
        24,
        true,
        &[first, second],
    );
    assert!(run(chrome.path(), "Default", &Keys::new(PASSWORD)).is_err());

    #[cfg(unix)]
    {
        let chrome = chrome_folder(&[("Default", "Person", "")]);
        let outside = tempfile::tempdir().unwrap();
        modern_profile(outside.path(), "Elsewhere");
        std::fs::remove_dir(chrome.path().join("Default")).unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("Elsewhere"),
            chrome.path().join("Default"),
        )
        .unwrap();
        assert!(run(chrome.path(), "Default", &Keys::new(PASSWORD)).is_err());
    }
    assert_eq!(remembered(&app, "org-a"), None);
}

#[test]
fn f07_05_unsupported_webkit_cookies_are_skipped_and_failed_writes_roll_back() {
    let chrome = chrome_folder(&[("Default", "Person", "")]);
    let mut nameless = row(".example.test", "");
    nameless.value = "x";
    let mut kept = row(".example.test", "sessionid");
    kept.value = "fresh";
    kept.http_only = true;
    cookie_db(
        &chrome.path().join("Default/Network/Cookies"),
        24,
        true,
        &[nameless, kept],
    );
    let (_dir, app) = app_profile();
    let mut store = Memory {
        reject_nameless: true,
        ..Memory::default()
    };
    let result = import(
        chrome.path(),
        &app,
        "org-a",
        "Default",
        NOW,
        &Keys::denied(),
        &mut store,
    )
    .unwrap();
    assert_eq!((result.imported, result.skipped), (1, 1));

    let mut previous = Cookie::plain(".example.test", "sessionid", "previous");
    previous.http_only = true;
    let unrelated = Cookie::plain("other.test", "keep", "kept");
    let mut store = Memory {
        drop_http_only_for: Some("fresh"),
        cookies: vec![previous.clone(), unrelated.clone()],
        ..Memory::default()
    };
    let error = import(
        chrome.path(),
        &app,
        "org-b",
        "Default",
        NOW,
        &Keys::denied(),
        &mut store,
    )
    .unwrap_err();
    assert!(error.contains("restored"), "{error}");
    let saved = store
        .cookies
        .iter()
        .find(|c| c.name == "sessionid")
        .unwrap();
    assert_eq!(&*saved.value, "previous");
    assert!(store
        .cookies
        .iter()
        .any(|c| c.identity() == unrelated.identity()));
    assert_eq!(remembered(&app, "org-b"), None);

    let only_nameless = chrome_folder(&[("Default", "Person", "")]);
    let mut nameless = row(".example.test", "");
    nameless.value = "x";
    cookie_db(
        &only_nameless.path().join("Default/Network/Cookies"),
        24,
        true,
        &[nameless],
    );
    let mut store = Memory {
        reject_nameless: true,
        ..Memory::default()
    };
    assert!(import(
        only_nameless.path(),
        &app,
        "org-a",
        "Default",
        NOW,
        &Keys::denied(),
        &mut store,
    )
    .is_err());
    assert!(store.cookies.is_empty());
}
