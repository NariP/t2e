import type { StatusTone } from "@/components/ui/status-badge";
import type { Text } from "@/features/organizations/language";

export type RoutineWhenBusy = "queue" | "skip" | "reject";
export type RoutineSchedule = {
  nextRun: string;
  repeat: string;
  scheduleKind?: "clock" | "interval" | "cron";
  intervalMinutes?: number;
  cron?: string;
  precheckCommand?: string;
  precheckTimeoutSecs?: number;
};
type Run = { label: string; tone: StatusTone };

function runs(t: Text): Record<string, Run> {
  const done: Run = { label: t("Done", "완료"), tone: "success" };
  const queued: Run = { label: t("Queued", "대기 중"), tone: "neutral" };
  const failed: Run = { label: t("Failed", "실패"), tone: "error" };
  return {
    ready: queued,
    submitted: queued,
    queued,
    sleeping: { label: t("Waiting to continue", "기다리는 중"), tone: "info" },
    running: { label: t("Running", "실행 중"), tone: "info" },
    waiting: { label: t("Waiting for your reply", "승인·답변 대기"), tone: "warning" },
    succeeded: done,
    success: done,
    completed: done,
    done,
    idle: done,
    failed,
    failure: failed,
    stopped: { label: t("Stopped", "중단"), tone: "neutral" },
    cancelled: { label: t("Cancelled", "취소"), tone: "neutral" },
    rejected: { label: t("Refused, the chat was busy", "대화 중이라 거절"), tone: "warning" },
    skipped: { label: t("Skipped, the chat was busy", "대화 중이라 건너뜀"), tone: "neutral" },
    skipped_precheck: {
      label: t("Skipped by the pre-check", "사전 점검에서 건너뜀"),
      tone: "neutral",
    },
  };
}
export function routineRun(state: string, t: Text): Run {
  return runs(t)[state] ?? { label: t("Needs checking", "확인 필요"), tone: "warning" };
}

type BusyCopy = { badge: string; option: string; description: string };
function busy(when: RoutineWhenBusy, t: Text): BusyCopy {
  switch (when) {
    case "skip":
      return {
        badge: t("Skips when busy", "바쁘면 건너뛰기"),
        option: t("Skip this run", "이번 실행 건너뛰기"),
        description: t(
          "Quietly skips this run when the chat or project is busy.",
          "대상 대화나 프로젝트가 바쁘면 이번 회차를 조용히 건너뛰어요.",
        ),
      };
    case "reject":
      return {
        badge: t("Refuses when busy", "바쁘면 거절"),
        option: t("Refuse and record it", "거절하고 기록 남기기"),
        description: t(
          "Refuses the run so it does not mix with your conversation, and keeps a record.",
          "사람이 대화 중일 때 섞이지 않도록 거절하고 실행 기록에 남겨요.",
        ),
      };
    default:
      return {
        badge: t("Queues when busy", "바쁘면 대기열"),
        option: t("Add to the queue", "대기열에 넣기"),
        description: t(
          "Runs in order after the current work in the chat ends.",
          "대화가 진행 중이면 끝난 뒤 순서대로 이어서 실행해요.",
        ),
      };
  }
}
const WHEN_BUSY: readonly RoutineWhenBusy[] = ["queue", "skip", "reject"];
export function whenBusyOf(routine: { whenBusy?: string | null }): RoutineWhenBusy {
  return routine.whenBusy === "skip" || routine.whenBusy === "reject" ? routine.whenBusy : "queue";
}
export const whenBusyText = (when: RoutineWhenBusy, part: keyof BusyCopy, t: Text) =>
  busy(when, t)[part];
export const whenBusyOptions = (t: Text) =>
  WHEN_BUSY.map((value) => ({
    value,
    label: whenBusyText(value, "option", t),
  }));

const repeats = (t: Text): Record<string, string> => ({
  once: t("Once", "한 번"),
  daily: t("Daily", "매일"),
  weekdays: t("Weekdays", "평일"),
  weekly: t("Weekly", "매주"),
});
export function repeatText(repeat: string, t: Text) {
  return repeats(t)[repeat] ?? "";
}
export const repeatOptions = (t: Text) =>
  Object.keys(repeats(t)).map((value) => ({ value, label: repeatText(value, t) }));

function afterOutcome(on: string | null | undefined, t: Text) {
  switch (on) {
    case "failure":
      return t("after it fails or stops", "실패·중단 후");
    case "always":
      return t("after it ends", "종료 후");
    default:
      return t("after it succeeds", "성공 후");
  }
}
export const afterText = (parent: string | undefined, on: string | null | undefined, t: Text) =>
  `${parent || t("Earlier routine", "선행 루틴")} · ${afterOutcome(on, t)}`;

function cadence(r: RoutineSchedule, t: Text) {
  const minutes = r.intervalMinutes || 5;
  switch (r.scheduleKind) {
    case "interval":
      return t("Every {minutes} min", "{minutes}분마다", { minutes });
    case "cron":
      return `Cron ${r.cron || "* * * * *"}`;
    default:
      return repeatText(r.repeat, t);
  }
}
export const scheduleText = (
  r: RoutineSchedule,
  formatDateTime: (iso: string) => string,
  t: Text,
) =>
  [
    cadence(r, t),
    r.nextRun && formatDateTime(r.nextRun),
    r.precheckCommand && t("Checks first", "사전 점검"),
  ]
    .filter(Boolean)
    .join(" · ");
