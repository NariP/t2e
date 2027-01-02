import type { Text } from "@/features/organizations/language";
import type { Session } from "./workspace";
function labels(t: Text): Record<string, string> {
  return {
    queued: t("Waiting", "대기 중"),
    sleeping: t("Waiting to continue", "기다리는 중"),
    running: t("Running", "실행 중"),
    waiting: t("Needs attention", "확인 필요"),
    failed: t("Failed", "실패"),
    stopped: t("Stopped", "중단"),
  };
}
export const interruptedLabel = (t: Text) => t("Interrupted", "중단됨");
export const HAND_BACK_PROMPT = (t: Text) =>
  t(
    "This task was interrupted. Check the chat history and files and resume only the unfinished steps. Verify uncertain actions such as external sends before trying them again.",
    "중단된 작업이에요. 대화 기록과 파일 상태를 확인해서 끝난 부분은 반복하지 말고 남은 일만 이어서 해 주세요. 외부 전송처럼 결과가 불분명한 동작은 다시 실행하지 말고 먼저 확인해 주세요.",
  );
export function isInterrupted(session: Pick<Session, "status" | "interrupted">): boolean {
  return session.status === "failed" && session.interrupted === true;
}
export function shouldShowTodayStatus(session: Pick<Session, "status">): boolean {
  return ["running", "waiting", "queued", "sleeping"].includes(session.status);
}

const INTERRUPTED = "~interrupted";
const INCOMPLETE = "~incomplete";
const NEEDS_INPUT = "~needs-input";
const REPORTED = "~reported";
const UNCONFIRMED = "~unconfirmed";

export function sessionStatusKind(
  session: Pick<Session, "status" | "interrupted" | "runId" | "settingsHistory">,
): string {
  if (isInterrupted(session)) return INTERRUPTED;
  if (session.status !== "completed") return session.status;
  const outcome = session.settingsHistory
    ?.slice()
    .reverse()
    .find((e) => e.event === "task_outcome" && e.runId === session.runId)?.outcome;
  if (outcome?.status === "incomplete") return INCOMPLETE;
  if (outcome?.status === "needs_input") return NEEDS_INPUT;
  if (
    outcome?.status === "completed" &&
    outcome.source === "agent_report" &&
    outcome.evidence?.length &&
    !outcome.remaining?.length
  )
    return REPORTED;
  return UNCONFIRMED;
}

export function sessionStatusText(t: Text, kind: string): string {
  switch (kind) {
    case INTERRUPTED:
      return interruptedLabel(t);
    case INCOMPLETE:
      return t("Incomplete", "미완료");
    case NEEDS_INPUT:
      return t("Needs attention", "확인 필요");
    case REPORTED:
      return t("Reported done", "완료 보고");
    case UNCONFIRMED:
      return t("Reply ended · not confirmed done", "응답 종료 · 완료 미확인");
    default:
      return labels(t)[kind] || kind;
  }
}

export function sessionStatusLabel(
  session: Pick<Session, "status" | "interrupted" | "runId" | "settingsHistory">,
  t: Text,
): string {
  return sessionStatusText(t, sessionStatusKind(session));
}
