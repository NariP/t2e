import { attempt } from "@/lib/attempt";
import { openCapture } from "@/lib/capture-records";
import { errorMessage } from "@/lib/error-text";
import {
  type JournalEntry,
  type TodoStatus,
  dateKey,
  inPeriod,
  periodRange,
  setTodoStatus,
  todoStatus,
} from "@/lib/journal-view";
import {
  OPEN_THREAD_DUE_META,
  OPEN_THREAD_SOURCE_LABEL,
  type OpenThreadItem,
  classifyOpenThreadDue,
} from "@/lib/open-threads";
import { mutateRecord, readRecords, watchRecords } from "@/lib/records";
import { ChevronRight, Plus } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "./ui/button";
import { Pressable } from "./ui/rows";
import { StatusBadge } from "./ui/status-badge";
import "./today-brief-list.css";

const SHORT = 6;
const TODO_LABEL: Record<TodoStatus, string> = {
  todo: "할 일",
  "in-progress": "진행 중",
  waiting: "대기",
  done: "완료",
};
export type BriefChat = {
  id: string;
  title: string;
  project?: string;
  status: string;
  label: string;
};

function Section({
  title,
  count,
  action,
  children,
}: { title: string; count?: number; action?: ReactNode; children: ReactNode[] }) {
  const [all, setAll] = useState(false);
  const rest = children.length - SHORT;
  return (
    <section className="brief-section" aria-label={title}>
      <header>
        <h3>{title}</h3>
        {!!count && <span>{count}</span>}
        {action}
      </header>
      <ul>{all ? children : children.slice(0, SHORT)}</ul>
      {rest > 0 && !all && (
        <Button type="button" variant="ghost" size="xs" onClick={() => setAll(true)}>
          {rest}개 더 보기
        </Button>
      )}
    </section>
  );
}

function Row({
  label,
  title,
  meta,
  actions,
  onOpen,
}: {
  label: string;
  title: string;
  meta?: ReactNode;
  actions?: ReactNode;
  onOpen: () => void;
}) {
  return (
    <li className="brief-row">
      <span className="brief-label">{label}</span>
      <Pressable type="button" className="brief-title" title={title} onClick={onOpen}>
        {title}
      </Pressable>
      {meta && <span className="brief-meta">{meta}</span>}
      {actions && <span className="brief-actions">{actions}</span>}
    </li>
  );
}

function dueLabel(dueAt?: string | null) {
  const state = classifyOpenThreadDue(dueAt);
  if (state === "none" || !dueAt) return null;
  if (state === "scheduled") return dueAt.slice(5, 10).replace("-", "/");
  const { label, tone } = OPEN_THREAD_DUE_META[state];
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}

function useTodayTodos(skip: Set<string>) {
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  useEffect(() => {
    let live = true;
    const refresh = () =>
      void readRecords<JournalEntry[]>("journal", [])
        .then((rows) => {
          if (live) setEntries(rows);
        })
        .catch((e) => {
          if (live) setError(errorMessage(e, "할 일을 불러오지 못했어요."));
        });
    refresh();
    const unwatch = watchRecords("journal", refresh);
    return () => {
      live = false;
      unwatch();
    };
  }, []);
  const range = periodRange(dateKey(), "day");
  const todos = entries
    .filter((e) => e.kind === "todo" && !e.done && inPeriod(e, range) && !skip.has(e.id))
    .sort((a, b) => a.date.localeCompare(b.date));
  async function complete(entry: JournalEntry) {
    setBusy(entry.id);
    setError("");
    await attempt(
      async () => {
        const next = setTodoStatus(entry, "done", undefined, "오늘에서 완료");
        setEntries(await mutateRecord("journal", entry.id, next, entry));
      },
      (e) => setError(errorMessage(e, "할 일을 완료하지 못했어요.")),
      () => setBusy(""),
    );
  }
  return { todos, error, busy, complete };
}

export function TodayBriefList({
  waiting,
  running,
  chats,
  openThreads,
  suggestions,
  threadBusy,
  threadError,
  close,
  onAgents,
  onOpenChat,
  onOpenSource,
  onComplete,
  onArchive,
}: {
  waiting: number;
  running: number;
  chats: BriefChat[];
  openThreads: OpenThreadItem[];
  suggestions: string[];
  threadBusy: string;
  threadError: string;
  close: () => void;
  onAgents: () => void;
  onOpenChat: (id: string) => void;
  onOpenSource: (item: OpenThreadItem) => void;
  onComplete: (item: OpenThreadItem) => void;
  onArchive: (item: OpenThreadItem) => void;
}) {
  const { todos, error, busy, complete } = useTodayTodos(
    new Set(openThreads.filter((i) => i.sourceKind === "journal").map((i) => i.sourceId)),
  );
  const openTodo = (id?: string) => {
    close();
    openCapture({ view: "todo", id });
  };
  const isEmpty = !openThreads.length && !todos.length && !chats.length;
  return (
    <div className="brief-list">
      <Pressable type="button" className="brief-summary" onClick={onAgents}>
        <span>
          확인 필요 {waiting} · 실행 중 {running}
        </span>
        <span>
          실행 현황
          <ChevronRight size={14} aria-hidden="true" />
        </span>
      </Pressable>
      {(threadError || error) && <p role="alert">{threadError || error}</p>}
      {openThreads.length > 0 && (
        <Section title="미결" count={openThreads.length}>
          {openThreads.map((item) => (
            <Row
              key={item.id}
              label={OPEN_THREAD_SOURCE_LABEL[item.sourceKind] || item.sourceKind}
              title={item.title}
              meta={dueLabel(item.dueAt)}
              onOpen={() => onOpenSource(item)}
              actions={
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="brief-extra"
                    disabled={threadBusy === item.id}
                    aria-label={`${item.title} 보관`}
                    onClick={() => onArchive(item)}
                  >
                    보관
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={threadBusy === item.id}
                    aria-label={`${item.title} 완료`}
                    onClick={() => onComplete(item)}
                  >
                    완료
                  </Button>
                </>
              }
            />
          ))}
        </Section>
      )}
      <Section
        title="오늘 할 일"
        count={todos.length}
        action={
          <Button type="button" variant="ghost" size="xs" onClick={() => openTodo()}>
            <Plus size={13} aria-hidden="true" />
            추가
          </Button>
        }
      >
        {todos.map((entry) => (
          <Row
            key={entry.id}
            label={TODO_LABEL[todoStatus(entry)]}
            title={entry.title}
            onOpen={() => openTodo(entry.id)}
            actions={
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={busy === entry.id}
                aria-label={`${entry.title} 완료`}
                onClick={() => void complete(entry)}
              >
                완료
              </Button>
            }
          />
        ))}
      </Section>
      {chats.length > 0 && (
        <Section title="최근 대화">
          {chats.map((chat) => (
            <Row
              key={chat.id}
              label={chat.project ?? ""}
              title={chat.title}
              meta={["waiting", "running"].includes(chat.status) ? chat.label : null}
              onOpen={() => onOpenChat(chat.id)}
            />
          ))}
        </Section>
      )}
      {suggestions.length > 0 && (
        <section className="brief-section" aria-label="제안">
          <header>
            <h3>제안</h3>
          </header>
          {suggestions.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </section>
      )}
      {isEmpty && <p className="muted">지금 챙길 일이 없어요.</p>}
    </div>
  );
}
