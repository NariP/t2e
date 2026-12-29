import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import {
  type SavedRoutine,
  belongsToMessage,
  openCapture,
  useCaptureRecords,
} from "@/lib/capture-records";
import { optionalSync } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import { type JournalEntry, dateKey } from "@/lib/journal-view";
import { useNow } from "@/lib/use-now";
import {
  BookmarkCheck,
  CalendarDays,
  Clock3,
  ListTodo,
  MoreHorizontal,
  StickyNote,
} from "lucide-react";
import { Button } from "./ui/button";
import { Item } from "./ui/rows";
import "./capture.css";
function getReceiptLabel(t: Text, entry: JournalEntry, running: boolean) {
  if (entry.captureState === "pending")
    return running
      ? t("Original saved · Organizing…", "원문 저장됨 · 정리 중…")
      : t("Original saved · Category needs attention", "원문 저장됨 · 분류 확인 필요");
  switch (entry.kind) {
    case "todo":
      return t("Added to to-dos", "할 일에 추가됨");
    case "journal":
      return t("Saved to the journal", "일지에 저장");
    default:
      return entry.topic
        ? t("Saved to {topic}", "{topic}에 저장", { topic: entry.topic })
        : t("Saved to Memo", "메모에 저장");
  }
}

function getReminderLabel(t: Text, routine: SavedRoutine) {
  if (!routine.enabled) return t("Schedule off", "예약 꺼짐");
  return routine.purpose === "reminder"
    ? t("Notification scheduled", "알림 예약됨")
    : t("Task scheduled", "작업 예약됨");
}

export function CaptureReceipts({
  entries,
  routines,
  sessionId,
  messageId,
  activities = [],
  running,
  readOnly = false,
}: {
  entries: JournalEntry[];
  routines: SavedRoutine[];
  sessionId: string;
  messageId: string;
  activities?: { detail: string }[];
  running: boolean;
  readOnly?: boolean;
}) {
  const t = useText();
  const notes = entries.filter((e) => belongsToMessage(e, sessionId, messageId));
  const reminders = routines.filter((r) => belongsToMessage(r, sessionId, messageId));
  const latest = new Map<string, boolean>();
  for (const activity of activities) {
    optionalSync(() => {
      const e = JSON.parse(activity.detail);
      if (
        e.event === "t2e-tool" &&
        ["journal_save", "todo_update", "routine_save"].includes(e.action) &&
        e.source?.messageId === messageId &&
        e.source?.sessionId === sessionId
      )
        latest.set(e.action, !!e.error);
    });
  }
  const failed = [...latest.values()].some(Boolean);
  const hasReceipts = notes.length || reminders.length || failed;
  if (!hasReceipts) return null;
  return (
    <div
      className="capture-receipts"
      aria-label={t("What this message saved", "이 메시지의 저장 결과")}
    >
      {failed && (
        <ErrorLine>
          {t(
            "Some items couldn't be saved. The original stays in the chat.",
            "저장하지 못한 항목이 있어요. 원문은 대화에 남아 있어요.",
          )}
        </ErrorLine>
      )}
      {notes.map((e) => {
        const isDetailed = e.kind === "todo" || !!e.reminderId || !!e.hasDate;
        const label = getReceiptLabel(t, e, running);
        return (
          <Item
            variant="outline"
            key={e.id}
            type="button"
            className={`capture-receipt ${isDetailed ? "capture-receipt-card" : ""}`}
            onClick={() =>
              openCapture({ view: e.kind === "todo" ? "todo" : "memo", id: e.id, readOnly })
            }
          >
            <span className="capture-line">
              <BookmarkCheck size={15} />
              {label}
              {e.tentative && <span className="capture-badge">{t("Undecided", "미정")}</span>}
            </span>
            {isDetailed && (
              <>
                <strong>{e.title}</strong>
                <span className="capture-line">
                  <CalendarDays size={14} />
                  {e.done
                    ? t("{date} · T2E record · Done", "{date} · 티투이 기록 · 완료", {
                        date: e.date,
                      })
                    : t("{date} · T2E record", "{date} · 티투이 기록", { date: e.date })}
                </span>
              </>
            )}
            {!!e.checklist?.length && (
              <small>
                {t("{done}/{total} checked", "{done}/{total}개 확인", {
                  done: e.checklist.filter((i) => i.done).length,
                  total: e.checklist.length,
                })}
              </small>
            )}
          </Item>
        );
      })}
      {reminders.map((r) => (
        <Item
          variant="outline"
          type="button"
          key={r.id}
          className="capture-receipt capture-receipt-card"
          onClick={() => openCapture({ view: "reminders", id: r.id, readOnly })}
        >
          <span className="capture-line">
            <Clock3 size={15} />
            {getReminderLabel(t, r)}
          </span>
          <strong>{r.name}</strong>
          <span>
            {r.afterRoutine
              ? t("After the preceding task is done", "선행 작업 완료 후")
              : formatDateTime(r.nextRun)}{" "}
            {"· Mac" as const}
          </span>
          <small>
            {t("Runs while the Mac and T2E are on", "Mac과 티투이가 켜져 있을 때 실행")}
          </small>
        </Item>
      ))}
    </div>
  );
}
export function CaptureShortcuts({ readOnly = false }: { readOnly?: boolean }) {
  const t = useText();
  const { entries, routines } = useCaptureRecords();
  const day = dateKey();
  const now = useNow(60000);
  const todos = entries.filter((e) => e.kind === "todo" && !e.done && e.date <= day).length;
  const reminders = routines.filter(
    (r) => r.purpose === "reminder" && r.enabled && (r.afterRoutine || Date.parse(r.nextRun) > now),
  ).length;
  return (
    <nav
      className="capture-shortcuts"
      aria-label={t("Today's record shortcuts", "오늘 기록 바로가기")}
    >
      <Button variant="ghost" size="sm" onClick={() => openCapture({ view: "todo", readOnly })}>
        <ListTodo size={16} />
        {t("Today's to-dos", "오늘 할 일")} <span>{todos}</span>
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => openCapture({ view: "reminders", readOnly })}
      >
        <Clock3 size={16} />
        {t("Scheduled notifications", "예정 알림")} <span>{reminders}</span>
      </Button>
      <Button variant="ghost" size="sm" onClick={() => openCapture({ view: "recent", readOnly })}>
        <StickyNote size={16} />
        {t("Recently saved", "최근 저장")}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t("View all memos", "메모 모아보기")}
        onClick={() => openCapture({ view: "memo", readOnly })}
      >
        <MoreHorizontal />
      </Button>
    </nav>
  );
}
