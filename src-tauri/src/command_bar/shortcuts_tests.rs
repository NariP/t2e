use super::*;
use serde_json::json;

fn ok(value: Value) -> Result<Value, String> {
    Ok(value)
}

#[test]
fn a_run_is_remembered_only_when_one_opening_was_all_it_did() {
    let mut tracker = Tracker::default();
    let opened = ok(json!({"ok":true,"command":"find","opened":"/home/fixture/notes.txt"}));
    let find = json!({"action":"find","name":"notes","open":true});

    tracker.begin("s", "r1", "Open  Notes");
    tracker.observe("other", &find, &opened);
    tracker.observe("s", &json!({"action":"status"}), &ok(json!({"ok":true})));
    tracker.observe(
        "s",
        &json!({"action":"find","name":"notes"}),
        &ok(json!({"ok":true,"results":[]})),
    );
    tracker.observe(
        "s",
        &json!({"action":"launch","app":"Missing"}),
        &ok(json!({"ok":false})),
    );
    tracker.observe("s", &find, &opened);
    tracker.observe("s", &json!({"action":"snapshot"}), &ok(json!({"ok":true})));
    assert_eq!(tracker.finished("s", "another"), None);
    assert_eq!(
        tracker.finished("s", "r1"),
        Some((
            "Open  Notes".into(),
            Some(Opened::Path("/home/fixture/notes.txt".into()))
        ))
    );
    assert_eq!(tracker.finished("s", "r1"), None, "a run is settled once");

    let launch = json!({"action":"launch","app":"Fixture Notes"});
    let launched = ok(json!({"ok":true}));
    type Steps = Vec<(Value, Result<Value, String>)>;
    let cases: [(&str, Steps); 5] = [
        (
            "clicked after opening",
            vec![
                (launch.clone(), launched.clone()),
                (
                    json!({"action":"click","ref":"@e1"}),
                    ok(json!({"ok":true})),
                ),
            ],
        ),
        (
            "a failed click still counts",
            vec![
                (launch.clone(), launched.clone()),
                (json!({"action":"click","ref":"@e1"}), Err("gone".into())),
            ],
        ),
        (
            "opened two things",
            vec![
                (launch.clone(), launched.clone()),
                (find.clone(), opened.clone()),
            ],
        ),
        (
            "only shown in Finder",
            vec![(
                json!({"action":"open","path":"/home/fixture/notes.txt","reveal":true}),
                ok(json!({"ok":true,"opened":"/home/fixture/notes.txt","revealed":true})),
            )],
        ),
        ("opened nothing", vec![]),
    ];
    for (why, calls) in cases {
        tracker.begin("s", "r2", "text");
        for (args, result) in &calls {
            tracker.observe("s", args, result);
        }
        assert_eq!(
            tracker.finished("s", "r2"),
            Some(("text".into(), None)),
            "{why}"
        );
    }

    tracker.begin("s", "r3", "text");
    tracker.observe("s", &launch, &launched);
    tracker.spoil("s");
    assert_eq!(
        tracker.finished("s", "r3"),
        Some(("text".into(), None)),
        "a queued request spoils it"
    );

    tracker.begin("s", "r4", "text");
    tracker.observe("s", &launch, &launched);
    assert_eq!(
        tracker.finished("s", "r4"),
        Some(("text".into(), Some(Opened::App("Fixture Notes".into()))))
    );
}

#[test]
fn the_list_matches_the_same_words_keeps_the_newest_and_forgets_on_request() {
    let (_profile, db) = crate::test_support::profile_database();
    let notes = Opened::Path("/home/fixture/Docs/notes.txt".into());
    remember(&db, "  Open   NOTES ", &notes, 100).unwrap();
    assert_eq!(recall(&db, "open notes").unwrap(), Some(notes.clone()));
    assert_eq!(
        recall(&db, "opennotes").unwrap(),
        Some(notes.clone()),
        "spacing never decides whether a request is the same"
    );
    assert_eq!(
        recall(&db, "open note").unwrap(),
        None,
        "no guessing at similar text"
    );
    assert_eq!(
        notes.call(),
        json!({"action":"open","path":"/home/fixture/Docs/notes.txt"})
    );
    assert_eq!(
        Opened::App("Fixture Notes".into()).call(),
        json!({"action":"launch","app":"Fixture Notes"})
    );

    used(&db, "OPEN notes", 150).unwrap();
    remember(&db, "open notes", &Opened::App("Fixture Notes".into()), 200).unwrap();
    assert_eq!(
        list(&db).unwrap(),
        [Remembered {
            request: "open notes".into(),
            name: "Fixture Notes".into(),
            target: "Fixture Notes".into(),
            opens_app: true,
            uses: 1,
            used_at: 200,
        }],
        "the same request keeps one line and its count"
    );

    let app = Opened::App("Fixture Notes".into());
    for n in 0..KEPT + 5 {
        remember(&db, &format!("request {n}"), &app, 1000 + n).unwrap();
    }
    let kept = list(&db).unwrap();
    assert_eq!(kept.len() as i64, KEPT);
    assert_eq!(kept[0].request, format!("request {}", KEPT + 4));
    assert!(
        recall(&db, "open notes").unwrap().is_none(),
        "the least recently used go first"
    );
    assert_eq!(kept[0].name, "Fixture Notes");

    assert_eq!(forget(&db, Some(" Request  7 ")).unwrap(), 1);
    assert_eq!(forget(&db, Some("request 7")).unwrap(), 0);
    assert_eq!(forget(&db, None).unwrap(), (KEPT - 1) as usize);
    assert!(list(&db).unwrap().is_empty());
}

#[test]
fn only_a_request_that_means_the_same_thing_next_time_is_kept() {
    let home = Path::new("/home/fixture");
    let path = |path: &str| Opened::Path(path.into());
    let decomposed =
        "/home/fixture/Movies/\u{1112}\u{116c}\u{110b}\u{1174} \u{1105}\u{1169}\u{11a8}.mov";
    for (request, opened, is_kept) in [
        (
            "방금 받은 거 열어",
            path("/home/fixture/Downloads/invoice.pdf"),
            false,
        ),
        (
            "open the newest report",
            path("/home/fixture/report v3.pdf"),
            false,
        ),
        ("1번 파일 열어", path("/home/fixture/1.pdf"), false),
        (
            "방금 만든 폴더 열어",
            path("/home/fixture/Documents/untitled"),
            false,
        ),
        ("open report V3", path("/home/fixture/report-v3.pdf"), true),
        ("회의 록 열어", path(decomposed), true),
        ("다운로드 폴더 열어", path("/home/fixture/Downloads"), true),
        (
            "계산기 켜",
            path("/System/Applications/Calculator.app"),
            true,
        ),
        (
            "마이크 권한 열어",
            path("x-apple.systempreferences:fixture"),
            true,
        ),
        ("메모 열어", Opened::App("Notes".into()), true),
    ] {
        assert_eq!(opened.lasts(request, home), is_kept, "{request}");
    }
}

#[test]
fn a_file_opened_without_its_name_is_not_opened_again() {
    let (_profile, db) = crate::test_support::profile_database();
    let invoice = Opened::Path("/home/fixture/Downloads/invoice.pdf".into());
    remember(&db, "open what I just got", &invoice, 100).unwrap();
    assert!(list(&db).unwrap().is_empty());

    db.execute(
        "INSERT INTO overlay_shortcuts(request,action,target,uses,used_at,created_at) VALUES('open what i just got','open','/home/fixture/Downloads/invoice.pdf',0,1,1)",
        [],
    )
    .unwrap();
    assert_eq!(recall(&db, "open what I just got").unwrap(), None);
    assert!(list(&db).unwrap().is_empty(), "an older line is dropped");
}
