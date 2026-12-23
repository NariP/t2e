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
type Copy = readonly [en: string, ko: string];
type Run = readonly [en: string, ko: string, tone: StatusTone];

const DONE: Run = ["Done", "완료", "success"];
const QUEUED: Run = ["Queued", "대기 중", "neutral"];
const FAILED: Run = ["Failed", "실패", "error"];
const UNCERTAIN: Run = ["Needs checking", "확인 필요", "warning"];
const RUNS: Record<string, Run> = {
  ready: QUEUED,
  submitted: QUEUED,
  queued: QUEUED,
  sleeping: ["Waiting to continue", "기다리는 중", "info"],
  running: ["Running", "실행 중", "info"],
  waiting: ["Waiting for your reply", "승인·답변 대기", "warning"],
  succeeded: DONE,
  success: DONE,
  completed: DONE,
  done: DONE,
  idle: DONE,
  failed: FAILED,
  failure: FAILED,
  stopped: ["Stopped", "중단", "neutral"],
  cancelled: ["Cancelled", "취소", "neutral"],
  rejected: ["Refused, the chat was busy", "대화 중이라 거절", "warning"],
  skipped: ["Skipped, the chat was busy", "대화 중이라 건너뜀", "neutral"],
  skipped_precheck: ["Skipped by the pre-check", "사전 점검에서 건너뜀", "neutral"],
  uncertain: UNCERTAIN,
};
export function routineRun(state: string, t: Text): { label: string; tone: StatusTone } {
  const [en, ko, tone] = RUNS[state] ?? UNCERTAIN;
  return { label: t(en, ko), tone };
}

type BusyCopy = { badge: Copy; option: Copy; description: Copy };
const BUSY: Record<RoutineWhenBusy, BusyCopy> = {
  queue: {
    badge: ["Queues when busy", "바쁘면 대기열"],
    option: ["Add to the queue", "대기열에 넣기"],
    description: [
      "Runs in order after the current work in the chat ends.",
      "대화가 진행 중이면 끝난 뒤 순서대로 이어서 실행해요.",
    ],
  },
  skip: {
    badge: ["Skips when busy", "바쁘면 건너뛰기"],
    option: ["Skip this run", "이번 실행 건너뛰기"],
    description: [
      "Quietly skips this run when the chat or project is busy.",
      "대상 대화나 프로젝트가 바쁘면 이번 회차를 조용히 건너뛰어요.",
    ],
  },
  reject: {
    badge: ["Refuses when busy", "바쁘면 거절"],
    option: ["Refuse and record it", "거절하고 기록 남기기"],
    description: [
      "Refuses the run so it does not mix with your conversation, and keeps a record.",
      "사람이 대화 중일 때 섞이지 않도록 거절하고 실행 기록에 남겨요.",
    ],
  },
};
export function whenBusyOf(routine: { whenBusy?: string | null }): RoutineWhenBusy {
  return routine.whenBusy === "skip" || routine.whenBusy === "reject" ? routine.whenBusy : "queue";
}
export const whenBusyText = (when: RoutineWhenBusy, part: keyof BusyCopy, t: Text) =>
  t(...BUSY[when][part]);
export const whenBusyOptions = (t: Text) =>
  (Object.keys(BUSY) as RoutineWhenBusy[]).map((value) => ({
    value,
    label: whenBusyText(value, "option", t),
  }));

const REPEAT: Record<string, Copy> = {
  once: ["Once", "한 번"],
  daily: ["Daily", "매일"],
  weekdays: ["Weekdays", "평일"],
  weekly: ["Weekly", "매주"],
};
export function repeatText(repeat: string, t: Text) {
  const words = REPEAT[repeat];
  return words ? t(...words) : "";
}
export const repeatOptions = (t: Text) =>
  Object.keys(REPEAT).map((value) => ({ value, label: repeatText(value, t) }));

const AFTER_SUCCESS: Copy = ["after it succeeds", "성공 후"];
const AFTER: Record<string, Copy> = {
  success: AFTER_SUCCESS,
  failure: ["after it fails or stops", "실패·중단 후"],
  always: ["after it ends", "종료 후"],
};
export const afterText = (parent: string | undefined, on: string | null | undefined, t: Text) =>
  `${parent || t("Earlier routine", "선행 루틴")} · ${t(...(AFTER[on ?? ""] ?? AFTER_SUCCESS))}`;

function cadence(r: RoutineSchedule, t: Text) {
  const minutes = r.intervalMinutes || 5;
  switch (r.scheduleKind) {
    case "interval":
      return t(`Every ${minutes} min`, `${minutes}분마다`);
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
