import type { Session } from "./workspace";
const labels: Record<string, string> = {
  queued: "대기 중",
  sleeping: "기다리는 중",
  running: "실행 중",
  waiting: "확인 필요",
  failed: "실패",
  stopped: "중단",
};
export function shouldShowTodayStatus(session: Pick<Session, "status">): boolean {
  return ["running", "waiting", "queued", "sleeping"].includes(session.status);
}

export function sessionStatusLabel(
  session: Pick<Session, "status" | "runId" | "settingsHistory">,
): string {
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
