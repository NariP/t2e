use super::*;
use crate::language::Language;
use serde_json::json;

fn request(root: &Path, value: Value) -> Result<Value, String> {
    dispatch(
        root,
        serde_json::from_value(value).map_err(|e| e.to_string())?,
    )
}

fn reports() -> Value {
    json!({
        "manifest": {
            "schemaVersion": 1,
            "packageId": "reports",
            "name": "Reports",
            "version": "1.0.0",
            "kind": "addon",
            "panels": [{"id": "list", "title": "Reports", "entry": "views/list.json"}],
            "headers": [{"id": "open", "title": "Open reports", "panel": "list"}],
            "scripts": []
        },
        "files": {"views/list.json": {"type": "list", "items": ["Weekly report"]}}
    })
}

fn named_reports() -> Value {
    let mut value = reports();
    value["manifest"]["names"] = json!({"ko": "보고서"});
    value["manifest"]["panels"][0]["titles"] = json!({"ko": "보고서 목록"});
    value["manifest"]["headers"][0]["titles"] = json!({"en": "Open reports", "ko": "보고서 열기"});
    value
}

#[test]
fn an_addon_names_itself_and_its_panels_and_headers_per_language_and_keeps_them_when_installed() {
    let dir = tempfile::tempdir().unwrap();
    let value = named_reports();
    let installed = request(
        dir.path(),
        json!({"op":"install","origin":"local:reports","bundle":value,"context":null}),
    )
    .unwrap();
    assert_eq!(installed["bundle"], value);
    let parsed: manifest::Bundle = serde_json::from_value(value).unwrap();
    assert_eq!(parsed.manifest.display_name(Language::Korean), "보고서");
    assert_eq!(parsed.manifest.display_name(Language::English), "Reports");
    let plain: manifest::Bundle = serde_json::from_value(reports()).unwrap();
    assert_eq!(plain.manifest.display_name(Language::Korean), "Reports");
    assert_eq!(serde_json::to_value(&plain).unwrap(), reports());
}

#[test]
fn per_language_text_takes_only_language_codes_and_text_as_valid_as_the_default() {
    let dir = tempfile::tempdir().unwrap();
    let preview = |value: Value| request(dir.path(), json!({"op":"preview","bundle":value}));
    for (place, text) in [
        ("/manifest/names", json!({"JA": "レポート"})),
        ("/manifest/names", json!({"korean": "보고서"})),
        ("/manifest/names", json!({"k": "보고서"})),
        ("/manifest/names", json!({"": "보고서"})),
        ("/manifest/names", json!({"ko_KR": "보고서"})),
        ("/manifest/names", json!({})),
        ("/manifest/names", json!({"ko": "  "})),
        ("/manifest/names", json!({"ko": "가".repeat(61)})),
        ("/manifest/names", json!({"ko": 1})),
        ("/manifest/panels/0/titles", json!({"ko": "목록\u{7}"})),
        ("/manifest/panels/0/titles", json!({"fr!": "Rapports"})),
        ("/manifest/headers/0/titles", json!({"ko": ""})),
    ] {
        let mut value = named_reports();
        *value.pointer_mut(place).unwrap() = text.clone();
        assert!(preview(value).is_err(), "{place} {text}");
    }
    let mut connector = json!({"manifest":{"schemaVersion":1,"packageId":"catalog","name":"Catalog","version":"1.0.0","kind":"connector","baseUrl":"https://catalog.example.invalid","actions":[{"id":"products","title":"Products","operation":"read","path":"/products"}]},"files":{}});
    assert!(preview(connector.clone()).is_ok());
    connector["manifest"]["names"] = json!({"ko": "카탈로그"});
    assert!(preview(connector).is_err());
}

#[test]
fn a_bundled_addon_installed_before_it_had_per_language_text_still_counts_as_installed() {
    let dir = tempfile::tempdir().unwrap();
    request(
        dir.path(),
        json!({"op":"install","origin":"local:reports","bundle":reports(),"context":null}),
    )
    .unwrap();
    crate::artifacts::require_installed(dir.path(), &named_reports(), "Reports").unwrap();
    crate::artifacts::require_installed(dir.path(), &reports(), "Reports").unwrap();
    let mut renamed = named_reports();
    renamed["manifest"]["panels"][0]["title"] = json!("Other");
    assert!(crate::artifacts::require_installed(dir.path(), &renamed, "Reports").is_err());
}

#[test]
fn an_addon_installed_with_other_per_language_text_is_not_the_bundled_addon() {
    let dir = tempfile::tempdir().unwrap();
    let mut other = named_reports();
    other["manifest"]["names"] = json!({"ko": "다른 이름"});
    request(
        dir.path(),
        json!({"op":"install","origin":"local:reports","bundle":other,"context":null}),
    )
    .unwrap();
    assert!(crate::artifacts::require_installed(dir.path(), &named_reports(), "Reports").is_err());
}

#[test]
fn every_addon_shipped_with_the_app_is_valid_and_has_a_korean_name() {
    let addons = Path::new(env!("CARGO_MANIFEST_DIR")).join("../addons");
    let shipped = bundled_addons().unwrap();
    let mut checked = 0;
    for entry in fs::read_dir(&addons).unwrap() {
        let folder = entry.unwrap().path();
        let definition = folder.join("artifact.json");
        if !definition.is_file() {
            continue;
        }
        let manifest: Value = read_json(&definition).unwrap();
        let mut files = serde_json::Map::new();
        for panel in manifest["panels"].as_array().into_iter().flatten() {
            let entry = panel["entry"].as_str().unwrap();
            files.insert(entry.into(), read_json(&folder.join(entry)).unwrap());
        }
        for script in manifest["scripts"].as_array().into_iter().flatten() {
            let entry = script.as_str().unwrap();
            files.insert(entry.into(), read_json(&folder.join(entry)).unwrap());
        }
        let bundle: manifest::Bundle =
            serde_json::from_value(json!({"manifest": manifest, "files": files})).unwrap();
        bundle.validate().unwrap();
        assert_ne!(
            bundle.manifest.display_name(Language::Korean),
            bundle.manifest.name,
            "{}",
            folder.display()
        );
        assert!(shipped.contains(&serde_json::to_value(bundle).unwrap()));
        checked += 1;
    }
    assert!(checked >= 6, "{checked}");
}

#[test]
fn text_for_a_language_the_app_does_not_show_yet_is_kept_and_the_default_is_shown() {
    let dir = tempfile::tempdir().unwrap();
    let mut value = named_reports();
    value["manifest"]["names"] = json!({"ja": "レポート", "pt-BR": "Relatórios"});
    value["manifest"]["panels"][0]["titles"] = json!({"fr": "Rapports", "ko": "목록"});
    let shown = request(dir.path(), json!({"op":"preview","bundle":value})).unwrap();
    assert_eq!(
        shown["manifest"]["names"],
        json!({"ja": "レポート", "pt-BR": "Relatórios"})
    );
    assert_eq!(
        shown["manifest"]["panels"][0]["titles"],
        json!({"fr": "Rapports", "ko": "목록"})
    );
    let manifest: Manifest = serde_json::from_value(shown["manifest"].clone()).unwrap();
    assert_eq!(manifest.display_name(Language::Korean), manifest.name);
    assert_eq!(manifest.display_name(Language::English), manifest.name);
}

fn install_addon(root: &Path, bundle: &Value) -> PathBuf {
    let item = request(
        root,
        json!({"op":"install","origin":format!("local:{}", Uuid::new_v4()),"bundle":bundle,"context":null}),
    )
    .unwrap();
    root.join("addons").join(item["folder"].as_str().unwrap())
}

fn billing_bundle() -> Value {
    serde_json::to_value(
        read_bundle(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../addons/billing-console"))
            .unwrap(),
    )
    .unwrap()
}

#[test]
fn startup_restores_bundled_names_and_titles_once() {
    let dir = tempfile::tempdir().unwrap();
    let bundled = billing_bundle();
    let path = install_addon(
        dir.path(),
        &crate::artifacts::without_per_language_names(&bundled),
    );
    let meta = fs::read(path.join(LOCAL)).unwrap();
    assert_eq!(restore_addon_names(dir.path()).unwrap(), 1);
    crate::artifacts::require_installed(dir.path(), &bundled, "Billing console").unwrap();
    assert_eq!(
        serde_json::to_value(read_bundle(&path).unwrap()).unwrap(),
        bundled
    );
    assert_eq!(fs::read(path.join(LOCAL)).unwrap(), meta);
    assert_eq!(restore_addon_names(dir.path()).unwrap(), 0);
}

#[test]
fn startup_keeps_named_custom_and_edited_addons_byte_for_byte() {
    let bundled = billing_bundle();
    let old = crate::artifacts::without_per_language_names(&bundled);
    let mut custom = reports();
    custom["manifest"]["name"] = bundled["manifest"]["name"].clone();
    let mut edited = old.clone();
    edited["files"]["panels/balance.json"]["items"][0] = json!("Edited");
    let mut translated = old;
    translated["manifest"]["names"] = json!({"fr":"Facturation"});
    for bundle in [bundled.clone(), custom, edited, translated] {
        let dir = tempfile::tempdir().unwrap();
        let file = install_addon(dir.path(), &bundle).join("artifact.json");
        let mut bytes = fs::read(&file).unwrap();
        bytes.push(b'\n');
        fs::write(&file, &bytes).unwrap();
        let legacy = install_addon(
            dir.path(),
            &crate::artifacts::without_per_language_names(&bundled),
        );
        assert_eq!(restore_addon_names(dir.path()).unwrap(), 1);
        assert_eq!(
            serde_json::to_value(read_bundle(&legacy).unwrap()).unwrap(),
            bundled
        );
        assert_eq!(fs::read(file).unwrap(), bytes);
    }
}

#[test]
fn startup_restores_names_even_with_an_unreadable_addon() {
    let dir = tempfile::tempdir().unwrap();
    let broken = install_addon(dir.path(), &reports());
    install_addon(
        dir.path(),
        &crate::artifacts::without_per_language_names(&billing_bundle()),
    );
    fs::write(broken.join("artifact.json"), "{").unwrap();
    assert_eq!(restore_addon_names(dir.path()).unwrap(), 1);
}
