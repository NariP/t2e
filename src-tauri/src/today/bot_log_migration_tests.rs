use super::*;
use serde_json::json;

fn day(s: &str) -> NaiveDate {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
}

const LEGACY: &str = "Always answer in short Korean sentences.
2026-12-18 v2.9 완료, 스테이징 배포 확인
12/10 PR #318 머지, 브랜치 정리
작업 34a6e398-4eff-4507-77b4-1fdb132e23a1 보고: 문서 저장
남은 일: 결제 화면 테스트
교훈(12/18 사용자 지적): 확인 질문은 요청한 것 하나만 본다.
사용자는 프론트엔드 개발자.
Never push to main without asking.
## 배포 기록 (2026-12-05)
- 1차 배포 완료
- v1.5.0 released
## 팀 구성
- 디자이너 1명, 개발자 2명
- 12/7 회의 완료
## SOUL
Calm release manager";

fn fixture() -> (tempfile::TempDir, Connection) {
    let home = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(home.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,memory) VALUES('b','bot','Planner','one',?)",
        [LEGACY],
    )
    .unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org,memory) VALUES('c','bot','Quiet','one','Prefers tables.'),('x','bot','Far','two','2026-12-01 v1 배포 완료');",
    )
    .unwrap();
    (home, db)
}

fn lines(v: &Value, field: &str) -> Vec<String> {
    v[field]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["line"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn the_classifier_marks_dated_status_versions_and_task_ids_as_work_log_and_keeps_rules_and_facts() {
    for line in [
        "2026-12-18 v2.9 완료, 스테이징 배포 확인",
        "12/10 PR #318 머지, 브랜치 정리",
        "작업 34a6e398-4eff-4507-77b4-1fdb132e23a1 보고: 문서 저장",
        "남은 일: 결제 화면 테스트",
        "- 2026-11-30 deployed build 824be52d",
        "v3.1 shipped to production",
    ] {
        let (log, reason) = classify(line, false);
        assert!(log, "{line} should move: {reason}");
        assert!(!reason.is_empty());
    }
    for line in [
        "교훈(12/18 사용자 지적): 확인 질문은 요청한 것 하나만 본다.",
        "사용자는 프론트엔드 개발자.",
        "Never push to main without asking.",
        "공고마다 파견 여부 확인.",
        "경력 2021.11~2023.09 홈·주문 화면",
        "Always answer in short Korean sentences.",
        "https://example.test/a/12/10/done",
    ] {
        let (log, reason) = classify(line, false);
        assert!(!log, "{line} should stay: {reason}");
    }
    assert!(!classify("- 1차 배포 완료", false).0);
    assert!(classify("- 1차 배포 완료", true).0);
}

#[test]
fn a_preview_lists_moves_and_keeps_with_reasons_and_writes_nothing() {
    let (home, db) = fixture();
    let before: String = db
        .query_row("SELECT memory FROM spaces WHERE id='b'", [], |r| r.get(0))
        .unwrap();
    let preview = preview(&db, "one", None, &[], day("2026-12-18")).unwrap();
    let bots: Vec<&str> = preview
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["bot"].as_str().unwrap())
        .collect();
    assert_eq!(bots, ["b", "c"]);
    let b = &preview[0];
    assert_eq!(b["name"], "Planner");
    let moved = lines(b, "moveToLog");
    assert_eq!(
        moved,
        [
            "2026-12-18 v2.9 완료, 스테이징 배포 확인",
            "12/10 PR #318 머지, 브랜치 정리",
            "작업 34a6e398-4eff-4507-77b4-1fdb132e23a1 보고: 문서 저장",
            "남은 일: 결제 화면 테스트",
            "## 배포 기록 (2026-12-05)",
            "- 1차 배포 완료",
            "- v1.5.0 released",
            "- 12/7 회의 완료",
        ]
    );
    let kept = lines(b, "keep");
    assert!(kept.contains(&"## 팀 구성".to_owned()));
    assert!(kept.contains(&"사용자는 프론트엔드 개발자.".to_owned()));
    assert!(!kept.iter().any(|l| l.contains("Calm release manager")));
    assert!(b["moveToLog"][0]["reason"].as_str().unwrap().len() > 3);
    assert!(b["keep"][0]["reason"].as_str().unwrap().len() > 3);
    let (start, end) = (
        b["beforeChars"].as_u64().unwrap(),
        b["afterChars"].as_u64().unwrap(),
    );
    assert!(end < start, "{start} -> {end}");
    let titles: Vec<&str> = b["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles.len(), 3);
    assert_eq!(titles[1], "배포 기록 (2026-12-05)");
    assert_eq!(b["entries"][1]["date"], "2026-12-05");
    assert_eq!(b["entries"][2]["date"], "2026-12-07");
    assert_eq!(preview[1]["moveToLog"], json!([]));
    let after: String = db
        .query_row("SELECT memory FROM spaces WHERE id='b'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(before, after);
    let logged: i64 = db
        .query_row("SELECT count(*) FROM bot_log", [], |r| r.get(0))
        .unwrap();
    assert_eq!(logged, 0);
    drop(db);
    let path = home.path().join("workspace.sqlite3");
    let plain = Connection::open(&path).unwrap();
    plain
        .execute_batch("DROP TABLE bot_memory_sections; DROP TABLE bot_log;")
        .unwrap();
    drop(plain);
    let read_only = Connection::open_with_flags(
        &path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )
    .unwrap();
    let all = preview_all(&read_only, day("2026-12-18")).unwrap();
    assert_eq!(all.as_array().unwrap().len(), 3);
    assert_eq!(all[0]["moveToLog"], preview[0]["moveToLog"]);
}

#[test]
fn apply_moves_lines_into_the_log_in_one_transaction_and_running_it_again_changes_nothing() {
    let (_home, db) = fixture();
    let planned = preview(&db, "one", Some("b"), &[], day("2026-12-18")).unwrap();
    let applied = apply(&db, "one", "b", day("2026-12-18"), 5).unwrap();
    assert_eq!(applied["moved"], 8);
    assert_eq!(applied["entries"], 3);
    let rows: Vec<(String, String, String, String)> = db
        .prepare("SELECT key,title,source,body FROM bot_log WHERE bot='b' ORDER BY id")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(rows.len(), 3);
    assert!(rows
        .iter()
        .all(|r| r.2 == "migration" && r.0.starts_with("migration-")));
    assert!(rows[1].3.contains("- v1.5.0 released"));
    let memory = crate::today::bots::memory::load(&db, "b").unwrap();
    assert!(!memory.other.iter().any(|l| l.contains("v2.9")));
    assert!(memory.other.contains(&"## 팀 구성".to_owned()));
    assert_eq!(memory.soul, ["Calm release manager"]);
    let text: String = db
        .query_row("SELECT memory FROM spaces WHERE id='b'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        text.chars().count() as u64,
        planned[0]["afterChars"].as_u64().unwrap()
    );
    let again = apply(&db, "one", "b", day("2026-12-18"), 6).unwrap();
    assert_eq!(again["moved"], 0);
    let count: i64 = db
        .query_row("SELECT count(*) FROM bot_log", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 3);
    assert!(apply(&db, "one", "x", day("2026-12-18"), 7).is_err());
}

#[test]
fn a_failed_apply_leaves_memory_and_log_untouched() {
    let (_home, db) = fixture();
    db.execute_batch(
        "CREATE TRIGGER stop_log BEFORE INSERT ON bot_log WHEN NEW.title LIKE '배포%' BEGIN SELECT RAISE(ABORT,'blocked'); END;",
    )
    .unwrap();
    assert!(apply(&db, "one", "b", day("2026-12-18"), 5).is_err());
    let count: i64 = db
        .query_row("SELECT count(*) FROM bot_log", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
    let text: String = db
        .query_row("SELECT memory FROM spaces WHERE id='b'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(text, LEGACY);
}

#[test]
#[ignore = "reads a profile database named by T2E_BOT_LOG_PREVIEW_DB, read-only"]
fn preview_a_profile_database_read_only() {
    let (Ok(path), Ok(out)) = (
        std::env::var("T2E_BOT_LOG_PREVIEW_DB"),
        std::env::var("T2E_BOT_LOG_PREVIEW_OUT"),
    ) else {
        return;
    };
    let uri = format!(
        "file:{}?mode=ro",
        path.replace('%', "%25")
            .replace(' ', "%20")
            .replace('?', "%3f")
            .replace('#', "%23")
    );
    let db = Connection::open_with_flags(
        uri,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )
    .unwrap();
    let value = preview_all(&db, chrono::Local::now().date_naive()).unwrap();
    std::fs::write(out, serde_json::to_string_pretty(&value).unwrap()).unwrap();
}
