use super::*;
use zeroize::Zeroizing;
struct Fake;
impl vault::WrappingKey for Fake {
    fn load(&self, _: &Path, _: bool) -> Result<Zeroizing<Vec<u8>>, String> {
        Ok(Zeroizing::new(vec![8; 32]))
    }
}
#[test]
fn stored_contact_is_private_and_user_selection_cannot_expand_the_document_review() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    assert!(load(root, "work", &Fake).unwrap().is_empty());
    let mut profile = Profile::new();
    profile.insert(Key::Name, "Fixture Name".into());
    profile.insert(Key::Organization, "Example Co".into());
    save(root, "work", &Fake, &profile).unwrap();
    assert_eq!(load(root, "work", &Fake).unwrap(), profile);
    assert!(load(root, "other", &Fake).unwrap().is_empty());
    assert!(!std::fs::read(root.join("vault.sqlite"))
        .unwrap()
        .windows(12)
        .any(|part| part == b"Fixture Name"));
    let scan = Scan {
        url: "https://example.test/edit".into(),
        revision: 55.0,
        fields: vec![Field {
            reference: 2,
            key: Key::Name,
        }],
    };
    let mut book = Book::default();
    let tab = Uuid::new_v4();
    let (id, items) = book
        .remember(root, "work", tab, scan.clone(), &profile, 50)
        .unwrap();
    assert_eq!(items.len(), 1);
    assert!(book.take(root, "other", tab, id, 51).is_err());
    let grant = book.take(root, "work", tab, id, 51).unwrap();
    assert!(grant.selection(&[1], &profile).is_err());
    assert!(grant.selection(&[2, 2], &profile).is_err());
    assert_eq!(
        grant.selection(&[2], &profile).unwrap()[0]["value"],
        "Fixture Name"
    );
    assert!(book.take(root, "work", tab, id, 52).is_err());
    let (id, _) = book
        .remember(root, "work", tab, scan, &profile, 55)
        .unwrap();
    assert!(book.take(root, "work", tab, id, 355).is_err());
}
