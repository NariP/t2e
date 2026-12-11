use std::{cell::RefCell, path::Path};
use t2e::organizations::vault::{read_secret, write_secret, WrappingKey};
use zeroize::Zeroizing;

#[derive(Default)]
struct TestKey(RefCell<Option<[u8; 32]>>);
impl WrappingKey for TestKey {
    fn load(&self, _: &Path, new: bool) -> Result<Zeroizing<Vec<u8>>, String> {
        let mut key = self.0.borrow_mut();
        if key.is_none() && new {
            *key = Some([23; 32]);
        }
        key.as_ref()
            .map(|k| Zeroizing::new(k.to_vec()))
            .ok_or("Wrapping key unavailable".into())
    }
}
#[test]
fn secret_is_bound_to_its_reference_and_missing_key_does_not_reinitialize_existing_data() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let key = TestKey::default();
    let a = "36e33f60-87a7-4dda-83be-0677e3cf4ec4";
    let b = "34938533-ae99-42dd-bad6-faa62035ef88";
    write_secret(root, &key, a, b"synthetic alpha").unwrap();
    write_secret(root, &key, b, b"synthetic beta").unwrap();
    assert_eq!(&**read_secret(root, &key, a).unwrap(), b"synthetic alpha");
    let db = root.join("vault.sqlite");
    assert!(!std::fs::read(&db)
        .unwrap()
        .windows(9)
        .any(|w| w == b"synthetic"));
    assert!(write_secret(root, &TestKey::default(), a, b"replace").is_err());
    assert_eq!(&**read_secret(root, &key, a).unwrap(), b"synthetic alpha");
    let conn = rusqlite::Connection::open(db).unwrap();
    conn.execute(
        "UPDATE secrets SET ciphertext=(SELECT ciphertext FROM secrets WHERE id=?1) WHERE id=?2",
        [a, b],
    )
    .unwrap();
    assert!(read_secret(root, &key, b).is_err());
}
#[test]
fn vault_lifecycle_preserves_ciphertext_across_lock_restart_and_verified_unlock() {
    use t2e::organizations::vault::{control, status};
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    let k = TestKey::default();
    let id = uuid::Uuid::new_v4().to_string();
    assert_eq!(status(p).unwrap()["initialized"], false);
    control(p, &k, "initialize").unwrap();
    write_secret(p, &k, &id, b"fixture-value").unwrap();
    control(p, &k, "lock").unwrap();
    assert_eq!(status(p).unwrap()["locked"], true);
    assert!(read_secret(p, &k, &id).is_err());
    assert!(write_secret(p, &k, &id, b"override").is_err());
    assert!(control(p, &TestKey::default(), "unlock").is_err());
    assert!(control(p, &k, "initialize").is_err());
    control(p, &k, "unlock").unwrap();
    assert_eq!(
        read_secret(p, &k, &id).unwrap().as_slice(),
        b"fixture-value"
    );
}
#[test]
fn transferring_a_selected_t2e_profile_copies_only_the_reviewed_manual_account() {
    use serde_json::json;
    use t2e::{organizations::vault_transfer::Transfer, profile::ProfileRoot};
    let source = tempfile::tempdir().unwrap();
    let dest = tempfile::tempdir().unwrap();
    let a = uuid::Uuid::new_v4().to_string();
    let b = uuid::Uuid::new_v4().to_string();
    let old = TestKey::default();
    let new = TestKey::default();
    let profile = ProfileRoot(source.path().to_owned());
    profile.write("organizations",&json!({"accounts":[{"id":a,"label":"A","service":"demo","kind":"password"},{"id":b,"label":"B","service":"demo","kind":"session"}]})).unwrap();
    write_secret(source.path(), &old, &a, b"fictional-secret").unwrap();
    write_secret(source.path(), &old, &b, b"fictional-session").unwrap();
    let transfer = Transfer::review(dest.path(), source.path()).unwrap();
    let summary = transfer.summary();
    assert_eq!(summary["entries"].as_array().unwrap().len(), 1);
    let id = summary["entries"][0]["id"].as_str().unwrap().to_owned();
    assert!(!summary.to_string().contains("fictional"));
    assert!(transfer
        .apply(dest.path(), &old, &new, std::slice::from_ref(&b))
        .is_err());
    transfer
        .apply(dest.path(), &old, &new, std::slice::from_ref(&id))
        .unwrap();
    assert_eq!(
        read_secret(dest.path(), &new, &id).unwrap().as_slice(),
        b"fictional-secret"
    );
    assert!(read_secret(dest.path(), &new, &b).is_err());
}
