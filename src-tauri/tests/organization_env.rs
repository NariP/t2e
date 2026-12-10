use std::{fs, path::Path};
use t2e::organizations::{
    env_import::Preview,
    vault::{read_secret, WrappingKey},
};
use zeroize::Zeroizing;
struct TestKey;
impl WrappingKey for TestKey {
    fn load(&self, _: &Path, _: bool) -> Result<Zeroizing<Vec<u8>>, String> {
        Ok(Zeroizing::new(vec![44; 32]))
    }
}
#[test]
fn env_preview_exposes_names_only_and_commits_only_selected_unchanged_values() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join(".env");
    fs::write(
        &file,
        "# Comment\nexport MAIL_TOKEN='synthetic with # literal'\nSKIP_TOKEN=synthetic-only\n",
    )
    .unwrap();
    let p = Preview::open(&file).unwrap();
    let view = serde_json::to_value(p.summary()).unwrap();
    assert!(!view.to_string().contains("synthetic"));
    assert_eq!(view["entries"].as_array().unwrap().len(), 2);
    let selected = view["entries"][0]["id"].as_str().unwrap().to_owned();
    let omitted = view["entries"][1]["id"].as_str().unwrap();
    p.apply(temp.path(), &TestKey, std::slice::from_ref(&selected))
        .unwrap();
    assert_eq!(
        read_secret(temp.path(), &TestKey, &selected)
            .unwrap()
            .as_slice(),
        b"synthetic with # literal"
    );
    assert!(read_secret(temp.path(), &TestKey, omitted).is_err());
    fs::write(&file, "MAIL_TOKEN=changed\nSKIP_TOKEN=gone").unwrap();
    assert!(p
        .apply(temp.path(), &TestKey, std::slice::from_ref(&selected))
        .is_err());
    assert_eq!(
        read_secret(temp.path(), &TestKey, &selected)
            .unwrap()
            .as_slice(),
        b"synthetic with # literal"
    );
}

#[test]
fn a_last_empty_assignment_clears_the_earlier_value_from_preview() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join(".env");
    std::fs::write(&file, "ALPHA=previous\nALPHA=\nBETA=keep").unwrap();
    let p = Preview::open(&file).unwrap().summary();
    let names: Vec<_> = p.entries.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(names, ["BETA"]);
}

#[test]
fn chosen_password_csv_previews_only_site_and_account_and_saves_only_selected_records() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("export.csv");
    fs::write(&path,"name,url,username,password,note\r\nDemo,https://demo.example/priv?opaque,alice,\"synthetic, password\",ignored\r\nDemo,https://demo.example/,bob,synthetic-other,unused\r\n").unwrap();
    let p = Preview::open_csv(&path).unwrap();
    let data = serde_json::to_value(p.summary()).unwrap();
    assert!(!data.to_string().contains("synthetic"));
    assert!(!data.to_string().contains("opaque"));
    assert!(!data.to_string().contains("ignored"));
    assert_eq!(data["entries"][0]["service"], "demo.example");
    assert!(data["entries"][0]["name"]
        .as_str()
        .unwrap()
        .contains("alice"));
    let id = data["entries"][0]["id"].as_str().unwrap().to_string();
    p.apply(dir.path(), &TestKey, std::slice::from_ref(&id))
        .unwrap();
    assert_eq!(
        read_secret(dir.path(), &TestKey, &id).unwrap().as_slice(),
        b"synthetic, password"
    );
    assert!(read_secret(
        dir.path(),
        &TestKey,
        data["entries"][1]["id"].as_str().unwrap()
    )
    .is_err());
    fs::write(&path, "name,username,password\nDemo,alice,replacement\n").unwrap();
    assert!(p.apply(dir.path(), &TestKey, &[id]).is_err());
}
