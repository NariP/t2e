import type { Session } from "./workspace";
const labels: Record<string, string> = {
  queued: "대기 중",
  sleeping: "기다리는 중",
  running: "실행 중",
  waiting: "확인 필요",
  failed: "실패",
  stopped: "중단",
};
export const INTERRUPTED_LABEL = "중단됨";
export const HAND_BACK_PROMPT =
  "중단된 작업이에요. 대화 기록과 파일 상태를 확인해서 끝난 부분은 반복하지 말고 남은 일만 이어서 해 주세요. 외부 전송처럼 결과가 불분명한 동작은 다시 실행하지 말고 먼저 확인해 주세요.";
export function isInterrupted(session: Pick<Session, "status" | "interrupted">): boolean {
  return session.status === "failed" && session.interrupted === true;
}
export function shouldShowTodayStatus(session: Pick<Session, "status">): boolean {
  return ["running", "waiting", "queued", "sleeping"].includes(session.status);
}

export function sessionStatusLabel(
  session: Pick<Session, "status" | "interrupted" | "runId" | "settingsHistory">,
): string {
  if (isInterrupted(session)) return INTERRUPTED_LABEL;
  if (session.status !== "completed") return labels[session.status] || session.status;
  const outcome = session.settingsHistory
    ?.slice()
    .reverse()
    .find((e) => e.event === "task_outcome" && e.runId === session.runId)?.outcome;
  if (outcome?.status === "incomplete") return "미완료";
  if (outcome?.status === "needs_input") return "확인 필요";
  if (
    outcome?.status === "completed" &&
    outcome.source === "agent_report" &&
    outcome.evidence?.length &&
    !outcome.remaining?.length
  )
    return "완료 보고";
  return "응답 종료 · 완료 미확인";
}
