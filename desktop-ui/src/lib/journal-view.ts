export type JournalPeriod = "day" | "week" | "month";
export type TodoStatus = "todo" | "in-progress" | "waiting" | "done";
export type JournalEntry = {
  id: string;
  org: string;
  projectId: string;
  date: string;
  kind: "todo" | "journal" | "memo";
  title: string;
  content: string;
  done: boolean;
  topic?: string;
  tentative?: boolean;
  hasDate?: boolean;
  checklist?: { text: string; done: boolean }[];
  reminderId?: string;
  captureState?: "pending" | "ready";
  source?: { sessionId: string; messageId: string; text?: string };
  receipts?: { sessionId: string; messageId: string }[];
  status?: TodoStatus;
  sourceUrl?: string;
  updatedAt?: string;
  completedAt?: string;
  completion?: { evidence: string; at: string };
};
export const dateKey = (value = new Date()) =>
  `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
export function periodRange(date: string, period: JournalPeriod) {
  const value = new Date(`${date}T12:00:00`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(value.getTime()) ||
    dateKey(value) !== date
  )
    throw new Error("날짜를 확인해 주세요.");
  const start = new Date(value);
  let end = new Date(value);
  if (period === "week") {
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    end = new Date(start);
    end.setDate(end.getDate() + 6);
  }
  if (period === "month") {
    start.setDate(1);
    end.setMonth(end.getMonth() + 1, 0);
  }
  return { start: dateKey(start), end: dateKey(end) };
}
export function todoStatus(entry: JournalEntry): TodoStatus {
  if (entry.done) return "done";
  if (entry.status === "in-progress" || entry.status === "waiting") return entry.status;
  return "todo";
}
export function inPeriod(entry: JournalEntry, range: { start: string; end: string }) {
  const completed = entry.completedAt || entry.completion?.at;
  const date =
    entry.kind === "todo" &&
    entry.done &&
    completed &&
    Number.isFinite(new Date(completed).getTime())
      ? dateKey(new Date(completed))
      : entry.date;
  return date <= range.end && (date >= range.start || (entry.kind === "todo" && !entry.done));
}
function todoCompletion(
  entry: JournalEntry,
  status: TodoStatus,
  now: string,
  evidence?: string,
): JournalEntry["completion"] {
  if (status !== "done") return undefined;
  if (evidence) return { evidence, at: now };
  return entry.done ? entry.completion : undefined;
}

export function setTodoStatus(
  entry: JournalEntry,
  status: TodoStatus,
  now = new Date().toISOString(),
  evidence?: string,
): JournalEntry {
  const completion = todoCompletion(entry, status, now, evidence?.trim());
  return {
    ...entry,
    status,
    done: status === "done",
    updatedAt: now,
    completedAt: status === "done" ? now : undefined,
    completion,
  };
}
