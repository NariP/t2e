use super::{super::project_git::tests::repository, *};

fn git(dir: &Path, args: &[&str]) -> String {
    let mut all = vec![
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
    ];
    all.extend(args);
    line(dir, &all).unwrap()
}
fn push(home: &Path, remote: &Path) -> Result<bool> {
    let cards = Cards::default();
    let refuse = |_: RemoteTransfer| Err("unexpected".to_owned());
    let ask = json!({"kind":"preview","operation":"push"});
    let plan = cards.handle(home, "t", serde_json::from_value(ask).unwrap(), refuse)?;
    let apply = json!({"kind":"apply","token":plan["token"]});
    let mut forced = false;
    cards.handle(home, "t", serde_json::from_value(apply).unwrap(), |sent| {
        let mut args = vec!["push".to_owned()];
        forced = sent.lease.is_some();
        args.extend(sent.lease);
        args.extend([remote.to_str().unwrap().to_owned(), sent.spec]);
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        line(sent.stage, &args).map(|_| ())
    })?;
    Ok(forced)
}

#[test]
fn a_rewritten_branch_is_pushed_with_a_lease_and_never_over_unseen_work() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let remote = tempfile::tempdir().unwrap();
    let (dir, remote) = (source.path(), remote.path());
    repository(dir);
    line(remote, &["init", "--bare", "-q"]).unwrap();
    git(
        dir,
        &["remote", "add", "origin", "https://example.invalid/a/b.git"],
    );
    let db = model::database(home.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','Project','one',?)",
        [dir.to_str().unwrap()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES('t','p','Work')",
        [],
    )
    .unwrap();
    let tip = || git(remote, &["rev-parse", "refs/heads/trunk"]);
    assert!(!push(home.path(), remote).unwrap());
    git(dir, &["commit", "--allow-empty", "-m", "Second"]);
    assert!(!push(home.path(), remote).unwrap());
    git(dir, &["commit", "--allow-empty", "--amend", "-m", "Better"]);
    assert!(push(home.path(), remote).unwrap());
    assert_eq!(tip(), git(dir, &["rev-parse", "HEAD"]));

    let parent = tip();
    let tree = git(remote, &["rev-parse", "refs/heads/trunk^{tree}"]);
    let other = git(
        remote,
        &["commit-tree", &tree, "-p", &parent, "-m", "Someone else"],
    );
    git(remote, &["update-ref", "refs/heads/trunk", &other]);
    git(dir, &["commit", "--allow-empty", "--amend", "-m", "Again"]);
    assert!(push(home.path(), remote).is_err());
    assert_eq!(tip(), other);
}

#[test]
fn reviewed_transfers_keep_the_matching_repository_header_without_reading_the_org_secret() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("repository");
    std::fs::create_dir(&dir).unwrap();
    repository(&dir);
    let root = ProfileRoot(tmp.path().to_owned());
    root.write("organizations",&json!({"accounts":[],"git":{"profiles":[{"id":"p","org":"org","name":"Org","email":"org@example.test","account":"missing"}],"bindings":[{"org":"org","repository":null,"profile":"p"}]}})).unwrap();
    let url = Url::parse("https://github.com/sample/repo.git").unwrap();
    git(
        &dir,
        &[
            "config",
            "http.https://github.com/sample/.extraHeader",
            "Authorization: Basic synthetic",
        ],
    );
    let before = std::fs::read(dir.join(".git/config")).unwrap();
    let header =
        clone::bound_header_with(&root, "org", &dir, &url, |_| panic!("used org credential"))
            .unwrap();
    assert_eq!(
        header.as_deref().map(String::as_str),
        Some("Authorization: Basic synthetic")
    );
    assert_eq!(std::fs::read(dir.join(".git/config")).unwrap(), before);
    let other = Url::parse("https://github.com/other/repo.git").unwrap();
    let auth = || clone::transfer_auth(&root, "org", &dir, &other, |_| panic!("unexpected secret"));
    assert!(matches!(auth(), Ok(clone::TransferAuth::Anonymous)));
    git(
        &dir,
        &[
            "config",
            "credential.https://github.com.helper",
            "!gh auth git-credential",
        ],
    );
    assert!(matches!(auth(), Ok(clone::TransferAuth::GitHubCli)));
    git(
        &dir,
        &[
            "config",
            "credential.https://github.com.helper",
            "!untrusted",
        ],
    );
    assert!(auth().is_err());
    let pinned = |login: &str| {
        format!("!f() {{ t=$(gh auth token --user '{login}') && [ -n \"$t\" ] || exit 1; GH_TOKEN=\"$t\" gh auth git-credential \"$@\"; }}; f")
    };
    let login = |helper: &str| clone::pinned_login(helper).map(str::to_owned);
    assert_eq!(
        login(&pinned("sample-user")).as_deref(),
        Some("sample-user")
    );
    for helper in [
        pinned("bad'; rm x; '"),
        pinned("-x"),
        pinned("a").replace("gh auth git-credential", "cat"),
        format!("{} {}", pinned("a"), pinned("b")),
    ] {
        assert_eq!(login(&helper), None, "{helper}");
    }
}
