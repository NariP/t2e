use super::disk::*;
use super::power::*;
use super::release::*;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::{tempdir, TempDir};

fn fixture() -> TempDir {
    tempdir().unwrap()
}
fn put(root: &Path, group: &str, name: &str, bytes: &[u8]) -> PathBuf {
    let dir = root.join("managed").join(group);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join(name);
    fs::write(&path, bytes).unwrap();
    path
}
#[test]
fn only_selected_idle_files_can_be_cleaned() {
    let profile = fixture();
    let root = profile.path();
    let cache = put(root, "cache", "safe", b"abc");
    let active = put(root, "cache", "active", b"12345");
    let writer = fs::File::open(active).unwrap();
    writer.lock_shared().unwrap();
    let result = put(root, "media", "finished", b"movie");
    let report = inventory(root).unwrap();
    assert_eq!(report.reclaimable, 3);
    let by_id = |id: &str| report.items.iter().find(|item| item.id == id).unwrap();
    assert!(by_id("cache/active").busy);
    let plan = preview(root, &["cache/safe".into()]).unwrap();
    assert!(cache.exists());
    clean(root, &plan).unwrap();
    assert!(!cache.exists() && result.exists());
    assert!(preview(root, &["cache/active".into()]).is_err());
}
#[test]
fn linked_attachments_are_previewed_and_only_exclusive_ones_removed() {
    let profile = fixture();
    let root = profile.path();
    let archived = put(
        root,
        "sessions",
        "one",
        br#"{"archived":true,"attachments":["both","exclusive"]}"#,
    );
    let live = put(
        root,
        "sessions",
        "two",
        br#"{"archived":false,"attachments":["both"]}"#,
    );
    let shared = put(root, "attachments", "both", b"shared");
    let exclusive = put(root, "attachments", "exclusive", b"remove me");
    let plan = preview(root, &["sessions/one".into()]).unwrap();
    assert_eq!(
        plan.items.iter().map(|v| v.id.as_str()).collect::<Vec<_>>(),
        vec!["attachments/exclusive", "sessions/one"]
    );
    assert!(preview(root, &["attachments/both".into()]).is_err());
    clean(root, &plan).unwrap();
    assert!(shared.exists() && live.exists() && !exclusive.exists() && !archived.exists());
}
#[test]
fn notice_is_persistent_and_counts_idle_cache_plus_temp_only() {
    let profile = fixture();
    let root = profile.path();
    let cache = put(root, "cache", "sparse", b"");
    fs::File::create(&cache)
        .unwrap()
        .set_len(1_999_999_999)
        .unwrap();
    let media = put(root, "media", "done", b"");
    fs::File::create(media)
        .unwrap()
        .set_len(2_100_000_000)
        .unwrap();
    assert_eq!(notice(root).unwrap(), None);
    let tmp = put(root, "temp", "x", b"x");
    assert_eq!(notice(root).unwrap(), Some(2_000_000_000));
    assert_eq!(notice(root).unwrap(), None);
    fs::remove_file(&tmp).unwrap();
    assert_eq!(notice(root).unwrap(), None);
    fs::write(tmp, "y").unwrap();
    assert_eq!(notice(root).unwrap(), Some(2_000_000_000));
}
#[test]
fn refuses_foreign_paths_stale_confirmations_and_unknown_session_references() {
    let profile = fixture();
    let root = profile.path();
    let outside = fixture();
    let other = outside.path().join("project");
    fs::write(&other, b"original").unwrap();
    let selected = put(root, "cache", "selected", b"1");
    std::os::unix::fs::symlink(&other, root.join("managed/cache/shortcut")).unwrap();
    assert!(preview(root, &["cache/shortcut".into()]).is_err());
    assert!(preview(root, &["cache/../../project".into()]).is_err());
    let plan = preview(root, &["cache/selected".into()]).unwrap();
    fs::OpenOptions::new()
        .append(true)
        .open(&selected)
        .unwrap()
        .write_all(b"2")
        .unwrap();
    assert!(clean(root, &plan).is_err());
    assert!(selected.exists());
    put(
        root,
        "sessions",
        "one",
        br#"{"archived":true,"attachments":["file"]}"#,
    );
    put(root, "sessions", "unknown", b"broken");
    put(root, "attachments", "file", b"potentially shared");
    assert!(preview(root, &["sessions/one".into()]).is_err());
    assert_eq!(fs::read(other).unwrap(), b"original");
}
#[test]
fn crossing_midnight_keeps_union_of_schedule_and_local_jobs() {
    let defaults = SleepSettings::default();
    assert_eq!(defaults.mode(0, 0), Mode::Off);
    assert_eq!(defaults.mode(0, 2), Mode::Mac);
    assert_eq!(defaults.mode(0, 1), Mode::Mac);
    let config = SleepSettings {
        during_work: false,
        window: Some(Window {
            start: 23 * 60,
            end: 7 * 60,
        }),
    };
    for minute in [1380, 1439, 0, 419] {
        assert_eq!(config.mode(minute, 0), Mode::Mac);
    }
    for minute in [420, 1379] {
        assert_eq!(config.mode(minute, 1), Mode::Off);
    }
    let enabled = SleepSettings {
        during_work: true,
        ..config
    };
    assert_eq!(enabled.mode(420, 1), Mode::Mac);
    assert!(!Window {
        start: 1440,
        end: 3
    }
    .valid());
}
#[test]
fn release_compares_semver_and_checks_product_hash_and_https_before_install() {
    let mut offer = Release {
        product: "t2e".into(),
        version: "0.10.0".into(),
        url: "https://example.test/release.pkg".into(),
        sha256: "ab".repeat(32),
    };
    assert!(offer.newer_than("0.2.0").unwrap());
    assert!(!offer.newer_than("0.10.0").unwrap());
    offer.url = "file:///tmp/foreign.pkg".into();
    assert!(offer.newer_than("0.2.0").is_err());
    offer.url = "https://example.test/release.pkg".into();
    offer.product = "different".into();
    assert!(offer.newer_than("0.2.0").is_err());
}

#[derive(Default)]
struct FakeDistribution {
    signatures: u32,
    approvals: u32,
    starts: u32,
    trusted: bool,
    hash_ok: bool,
}
impl Delivery for FakeDistribution {
    type Package = ();
    fn verified_manifest(&mut self) -> std::result::Result<Release, String> {
        self.signatures += 1;
        if !self.trusted {
            return Err("signature rejected".into());
        }
        Ok(Release {
            product: "t2e".into(),
            version: "0.2.0".into(),
            url: "https://example.test/update.pkg".into(),
            sha256: "ab".repeat(32),
        })
    }
    fn verify_package(&mut self, _: &Release) -> std::result::Result<(), String> {
        self.approvals += 1;
        if self.hash_ok {
            Ok(())
        } else {
            Err("wrong package digest".into())
        }
    }
    fn start(&mut self, _: ()) -> std::result::Result<(), String> {
        self.starts += 1;
        Ok(())
    }
}
#[test]
fn update_rechecks_authenticated_release_only_on_click() {
    let mut fake = FakeDistribution {
        trusted: true,
        ..Default::default()
    };
    assert_eq!(
        available(&mut fake, "0.1.0").unwrap().as_deref(),
        Some("0.2.0")
    );
    assert_eq!(available(&mut fake, "0.2.0").unwrap(), None);
    assert_eq!((fake.approvals, fake.starts), (0, 0));
    assert!(install(&mut fake, "0.1.0", "0.3.0").is_err());
    assert!(install(&mut fake, "0.1.0", "0.2.0").is_err());
    assert_eq!(fake.starts, 0);
    fake.hash_ok = true;
    install(&mut fake, "0.1.0", "0.2.0").unwrap();
    assert_eq!(fake.starts, 1);
    fake.trusted = false;
    assert!(available(&mut fake, "0.1.0").is_err());
    assert_eq!(fake.starts, 1);
}

#[test]
fn confirmed_cleanup_rearms_notice_even_if_today_was_closed() {
    let p = fixture();
    let root = p.path();
    let cache = put(root, "cache", "fill", b"");
    fs::File::create(&cache)
        .unwrap()
        .set_len(2_000_000_000)
        .unwrap();
    assert_eq!(notice(root).unwrap(), Some(2_000_000_000));
    clean(root, &preview(root, &["cache/fill".into()]).unwrap()).unwrap();
    fs::File::create(&cache)
        .unwrap()
        .set_len(2_000_000_000)
        .unwrap();
    assert_eq!(notice(root).unwrap(), Some(2_000_000_000));
}

#[test]
fn cleaning_temp_and_cache_preserves_all_studio_and_exported_artifacts() {
    use serde_json::json;
    use uuid::Uuid;
    let dir = fixture();
    let root = dir.path();
    let personal = json!({"organization":"personal"});
    let secret = "fixture-vault-secret-do-not-export";
    let managed = put(root, "cache", "image", b"image");
    let temp = put(root, "temp", "work", b"scratch");
    fs::write(root.join("vault.sqlite"), secret).unwrap();
    for (kind, folder, extra) in [
        (
            "connector",
            "connectors",
            json!({"baseUrl":"https://fixture.invalid","requiresAuth":true,"actions":[{"id":"read","title":"Read","operation":"read","path":"/records"}]}),
        ),
        ("workflow", "workflows", json!({"steps":["Add numbers"]})),
        ("script", "scripts", json!({"steps":["Open report"]})),
        (
            "addon",
            "addons",
            json!({"scripts":["scripts/main.json"],"panels":[],"headers":[]}),
        ),
    ] {
        let mut manifest = json!({"schemaVersion":1,"kind":kind,"name":"Parity","packageId":"parity","version":"1.0.0"});
        manifest
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let files = if kind == "addon" {
            json!({"scripts/main.json":{"type":"steps","steps":["Show totals"]}})
        } else {
            json!({})
        };
        let bundle = json!({"manifest":manifest,"files":files});
        let id = Uuid::new_v4();
        crate::artifacts::handle(
            root,
            json!({"op":"create","context":personal,"requestId":id,"bundle":bundle}),
        )
        .unwrap();
        crate::artifacts::handle(root, json!({"op":"export","context":personal,"id":id})).unwrap();
        assert!(root
            .join("studio/.out")
            .join(folder)
            .join("parity/artifact.json")
            .exists());
    }
    let report = inventory(root).unwrap();
    let ids = report.items.into_iter().map(|i| i.id).collect::<Vec<_>>();
    clean(root, &preview(root, &ids).unwrap()).unwrap();
    assert!(!managed.exists());
    assert!(!temp.exists());
    let rows = crate::artifacts::handle(root, json!({"op":"list","context":personal})).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 4);
    for folder in ["connectors", "workflows", "scripts", "addons"] {
        for parent in ["studio", "studio/.out"] {
            let path = root.join(parent).join(folder).join("parity");
            let opened = crate::artifacts::preview_folder(&path).unwrap();
            let body = serde_json::to_value(opened).unwrap();
            assert_eq!(body["bundle"]["manifest"]["name"], "Parity");
            assert!(!body.to_string().contains(secret));
            if folder == "addons" {
                assert_eq!(
                    body["bundle"]["files"]["scripts/main.json"]["steps"][0],
                    "Show totals"
                );
            }
        }
    }
    assert_eq!(
        fs::read_to_string(root.join("vault.sqlite")).unwrap(),
        secret
    );
}
