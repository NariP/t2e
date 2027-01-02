use super::*;
use serde_json::json;

fn shipped() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../connectors/templates")
}

fn write(dir: &Path, id: &str, value: Value) {
    std::fs::write(dir.join(format!("{id}.json")), value.to_string()).unwrap();
}

fn sample(id: &str) -> Value {
    json!({
        "schemaVersion": 1, "packageId": id, "name": "Sample", "version": "1.0.0",
        "kind": "connector", "baseUrl": "https://api.example.invalid", "requiresAuth": true,
        "regions": {"us": "api.example.invalid", "eu": "eu.example.invalid"},
        "authHint": "token",
        "actions": [{"id": "list", "title": "List", "operation": "read", "path": "/items"}]
    })
}

#[test]
fn shipped_templates_are_valid_declared_connectors() {
    let items = list(&shipped()).unwrap();
    let ids: Vec<_> = items.iter().map(|t| t["id"].as_str().unwrap()).collect();
    assert_eq!(
        ids,
        [
            "mixpanel",
            "mixpanel-export",
            "muse-peer",
            "openpickle-peer"
        ]
    );
    for item in &items[..2] {
        assert_eq!(item["regions"], json!(["us", "eu", "in"]));
        assert!(item["authHint"].as_str().is_some_and(|h| !h.is_empty()));
        assert!(item["manifest"].get("regions").is_none());
        assert!(item["manifest"].get("authHint").is_none());
        assert!(item["manifest"].get("provider").is_none());
    }
    let eu = bundle(&shipped(), "mixpanel-export", Some("eu")).unwrap();
    assert_eq!(eu.manifest.package_id, "mixpanel-export");
    let value = serde_json::to_value(&eu).unwrap();
    assert_eq!(value["manifest"]["baseUrl"], "https://data-eu.mixpanel.com");
    assert_eq!(value["files"], json!({}));
}

#[test]
fn a_template_bundle_uses_the_chosen_region_and_refuses_unknown_ones() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "sample", sample("sample"));
    let mut plain = sample("plain");
    plain.as_object_mut().unwrap().remove("regions");
    write(dir.path(), "plain", plain);
    let host = |b: Bundle| serde_json::to_value(b).unwrap()["manifest"]["baseUrl"].clone();
    assert_eq!(
        host(bundle(dir.path(), "sample", None).unwrap()),
        "https://api.example.invalid"
    );
    assert_eq!(
        host(bundle(dir.path(), "sample", Some("eu")).unwrap()),
        "https://eu.example.invalid"
    );
    assert_eq!(
        host(bundle(dir.path(), "plain", None).unwrap()),
        "https://api.example.invalid"
    );
    let items = list(dir.path()).unwrap();
    assert_eq!(items[1]["regions"], json!(["us", "eu"]));
    assert!(items[0].get("regions").is_none());
    for (id, region) in [
        ("sample", Some("in")),
        ("plain", Some("us")),
        ("missing", None),
        ("../sample", None),
        ("", None),
    ] {
        assert!(bundle(dir.path(), id, region).is_err(), "{id} {region:?}");
    }
}

#[test]
fn templates_that_do_not_validate_are_left_out() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "sample", sample("sample"));
    write(dir.path(), "renamed", sample("other"));
    let mut bad_host = sample("host");
    bad_host["regions"]["eu"] = json!("eu.example.invalid/path");
    write(dir.path(), "host", bad_host);
    let mut off = sample("off");
    off["regions"] = json!({"eu": "eu.example.invalid"});
    write(dir.path(), "off", off);
    let mut broken = sample("broken");
    broken["actions"] = json!([]);
    write(dir.path(), "broken", broken);
    std::fs::write(dir.path().join("notes.txt"), "x").unwrap();
    let ids: Vec<_> = list(dir.path())
        .unwrap()
        .iter()
        .map(|t| t["id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(ids, ["sample"]);
    for id in ["renamed", "host", "off", "broken"] {
        assert!(bundle(dir.path(), id, None).is_err(), "{id}");
    }
}
