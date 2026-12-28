use super::*;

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
        let (log, reason) = classify(line);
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
        let (log, reason) = classify(line);
        assert!(!log, "{line} should stay: {reason}");
    }
    assert!(!classify("- 1차 배포 완료").0);
}

#[test]
fn rule_signals_anywhere_in_a_line_keep_it_even_with_a_date_and_a_status_word() {
    for line in [
        "12/9 링크 열기: 브라우저 도구는 대화당 3탭 제한 → 새 탭 대신 기존 탭 재사용",
        "- PR 본문: 두괄식. 요약·리뷰 포인트 → 마지막에 확인 항목",
        "[사용자 지시 12/3] 커밋 전에 항상 테스트",
        "12/4 배포 확인 후 보고는 반드시 한 줄로",
        "2026-12-01 v2.1 완료 보고에는 링크를 넣지 말 것",
        "12/5 리뷰 완료 => 다음부터 요약 먼저",
        "12/6 스크린샷 확인은 한 번에 두 장까지 제한",
        "12/7 release check: never deploy on Friday",
        "2026-12-02 PR #12 merged, do not squash release branches",
        "12/8 deploy done; always tag the commit first",
        "- 보고 형식: 제목 한 줄, 본문 세 줄",
        "- Report format: title line, then three bullets",
        "- 사용자 결정(11/30): 랜딩 문구는 그대로 둠(다시 묻지 않기)",
        "- 증상: 빈 배열 → 화면 파싱 실패 → 로딩 유지",
        "12/7 배포 확인은 모의 화면만으로 끝내지 말고 실제 앱에서 본다",
        "- 커밋 메시지: 영어 명령형, 50자 이내",
        "Review comments: answer each one in the thread",
    ] {
        let (log, reason) = classify(line);
        assert!(!log, "{line} should stay: {reason}");
    }
    for line in [
        "2026-12-18 v2.8 검수: 앞면 반사 90→52% 개선",
        "12/2 PR #12 머지 → 배포 대기",
        "[테스트 세트] 12/2 시작, 12/4 둘 다 끔. 분석(f5549ed0) → 인계",
    ] {
        let (log, reason) = classify(line);
        assert!(log, "{line} should move: {reason}");
    }
    let (_, reason) = classify("12/9 링크 열기: 대화당 3탭 제한 → 기존 탭 재사용");
    assert!(reason.contains("rule"), "{reason}");
}

#[test]
fn undated_status_lines_with_a_concrete_object_move_and_bare_status_lines_stay() {
    for line in [
        "결제 화면 v2.3 배포됨",
        "PR #123 머지됨",
        "이슈 #45 진행 중",
        "PAY-210 대기 중, 디자인 답 기다림",
        "feat/bot-log 브랜치 반영됨",
        "src/today/bot_log.rs 정리 끝남",
        "\"온보딩 개편\" 작업 보류",
        "Checkout v1.4 shipped",
        "Issue #77 blocked by design review",
        "OPS-12 in progress",
        "fix/login-timeout merged",
        "docs/setup.md update done",
        "“Pricing page” deployed",
    ] {
        let (log, reason) = classify(line);
        assert!(log, "{line} should move: {reason}");
    }
    for line in [
        "배포 완료",
        "디자인 검토 진행 중",
        "done",
        "결제 화면 v2.3 배포됨 → 다음 버전부터는 체인지로그 먼저",
        "PR #123 머지됨, 머지 전에 반드시 리뷰",
        "Issue #77 blocked: never reopen without a repro",
        "https://example.test/a/12/10/done",
    ] {
        let (log, reason) = classify(line);
        assert!(!log, "{line} should stay: {reason}");
    }
}

#[test]
fn recognition_words_work_on_an_english_screen() {
    crate::language::pretend_system_language(crate::language::Language::English);
    assert!(super::classify("12월 5일 배포").0);
    assert!(super::classify("12/05 shipped").0);
    assert!(!super::classify("12월 5일 배포 금지").0);
    assert!(!super::classify("12/05 never deploy").0);
    assert!(!super::classify("12월 5일자").0);
    assert!(!super::classify("12/05 shipping").0);
}
