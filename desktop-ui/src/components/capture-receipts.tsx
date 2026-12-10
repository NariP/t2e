import { attemptSync } from "@/lib/attempt";
import {
  type SavedRoutine,
  belongsToMessage,
  openCapture,
  useCaptureRecords,
} from "@/lib/capture-records";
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
  const notes = entries.filter((e) => belongsToMessage(e, sessionId, messageId));
  const reminders = routines.filter((r) => belongsToMessage(r, sessionId, messageId));
  const latest = new Map<string, boolean>();
  for (const activity of activities) {
    attemptSync(
      () => {
        const e = JSON.parse(activity.detail);
        if (
          e.event === "t2e-tool" &&
          ["journal_save", "todo_update", "routine_save"].includes(e.action) &&
          e.source?.messageId === messageId &&
          e.source?.sessionId === sessionId
        )
          latest.set(e.action, !!e.error);
      },
      () => {},
    );
  }
  const failed = [...latest.values()].some(Boolean);
  if (!notes.length && !reminders.length && !failed) return null;
  return (
    <div className="capture-receipts" aria-label="이 메시지의 저장 결과">
      {failed && (
        <p role="alert" className="capture-save-error">
          저장하지 못한 항목이 있어요. 원문은 대화에 남아 있어요.
        </p>
      )}
      {notes.map((e) => {
        const pending = e.captureState === "pending";
        const detailed = e.kind === "todo" || !!e.reminderId || !!e.hasDate;
        const label = pending
          ? running
            ? "원문 저장됨 · 정리 중…"
            : "원문 저장됨 · 분류 확인 필요"
          : e.kind === "todo"
            ? "할 일에 추가됨"
            : e.kind === "journal"
              ? "일지에 저장"
              : `${e.topic || "메모"}에 저장`;
        return (
          <Item
            variant="outline"
            key={e.id}
            type="button"
            className={`capture-receipt ${detailed ? "capture-receipt-card" : ""}`}
            onClick={() =>
              openCapture({ view: e.kind === "todo" ? "todo" : "memo", id: e.id, readOnly })
            }
          >
            <span className="capture-line">
              <BookmarkCheck size={15} />
              {label}
              {e.tentative && <span className="capture-badge">미정</span>}
            </span>
            {detailed && (
              <>
                <strong>{e.title}</strong>
                <span className="capture-line">
                  <CalendarDays size={14} />
                  {e.date} · 티투이 기록{e.done ? " · 완료" : ""}
                </span>
              </>
            )}
            {!!e.checklist?.length && (
              <small>
                {e.checklist.filter((i) => i.done).length}/{e.checklist.length}개 확인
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
            {r.enabled ? (r.purpose === "reminder" ? "알림 예약됨" : "작업 예약됨") : "예약 꺼짐"}
          </span>
          <strong>{r.name}</strong>
          <span>
            {r.afterRoutine ? "선행 작업 완료 후" : new Date(r.nextRun).toLocaleString("ko-KR")} ·
            Mac
          </span>
          <small>Mac과 티투이가 켜져 있을 때 실행</small>
        </Item>
      ))}
    </div>
  );
}
export function CaptureShortcuts({ readOnly = false }: { readOnly?: boolean }) {
  const { entries, routines } = useCaptureRecords();
  const day = dateKey();
  const now = useNow(60000);
  const todos = entries.filter((e) => e.kind === "todo" && !e.done && e.date <= day).length;
  const reminders = routines.filter(
    (r) => r.purpose === "reminder" && r.enabled && (r.afterRoutine || Date.parse(r.nextRun) > now),
  ).length;
  return (
    <nav className="capture-shortcuts" aria-label="오늘 기록 바로가기">
      <Button variant="ghost" size="sm" onClick={() => openCapture({ view: "todo", readOnly })}>
        <ListTodo size={16} />
        오늘 할 일 <span>{todos}</span>
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => openCapture({ view: "reminders", readOnly })}
      >
        <Clock3 size={16} />
        예정 알림 <span>{reminders}</span>
      </Button>
      <Button variant="ghost" size="sm" onClick={() => openCapture({ view: "recent", readOnly })}>
        <StickyNote size={16} />
        최근 저장
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label="메모 모아보기"
        onClick={() => openCapture({ view: "memo", readOnly })}
      >
        <MoreHorizontal size={18} />
      </Button>
    </nav>
  );
}
