use super::finished_report;
use crate::language::Language;

#[test]
fn the_message_that_reports_a_finished_flow_follows_the_display_language() {
    assert_eq!(
        finished_report(Language::Korean, "Launch", 3),
        "플로우 ‘Launch’의 3개 단계가 끝났어요. 각 단계 결과를 확인하고 완료 내용과 남은 확인 사항만 사용자에게 보고하세요. 새 작업을 시작하지 마세요."
    );
    assert_eq!(
        finished_report(Language::English, "Launch", 3),
        "All 3 steps of the flow \"Launch\" are done.\nCheck each step's result.\nReport only what was completed and what still needs checking.\nDo not start new work."
    );
    assert_eq!(
        finished_report(Language::English, "Launch", 1),
        "The only step of the flow \"Launch\" is done.\nCheck its result.\nReport only what was completed and what still needs checking.\nDo not start new work."
    );
}
