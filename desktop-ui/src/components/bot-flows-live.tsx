import { type BotView, duration, sessionIndex, useBotViewOfChat } from "@/lib/bots";
import { openCaptureSource } from "@/lib/capture-records";
import { useStored } from "@/lib/stored";
import {
  type TaskRow,
  dayBucket,
  isOpen,
  noTasks,
  stateLabel,
  stateTone,
  taskRows,
  trail,
} from "@/lib/task-list";
import { progressLine } from "@/lib/task-now";
import { showTaskPanel } from "@/lib/task-panel";
import { useNow } from "@/lib/use-now";
import { useTaskProgress } from "@/lib/use-task-progress";
import type { Session } from "@/lib/workspace";
import { ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import { TaskModelChip } from "./bot-task-board";
import { FailedTasks } from "./failed-tasks";
import { OpenProjectFolder } from "./project-folders";
import { Fold } from "./ui/accordion";
import { Button } from "./ui/button";
import { Item } from "./ui/rows";
import { StatusBadge } from "./ui/status-badge";
import { useWorkbench } from "./workbench";
import "./bots.css";

export type BotTaskCounts = {
  warn: number;
  failed?: number;
  running: number;
  waiting: number;
  done: number;
  today: number;
};

export function useBotTaskRows({ bot, sessions }: BotView) {
  const rows = useMemo(() => {
    const { open, failed, done } = bot ? taskRows(bot, sessions) : noTasks;
    const warn = open.filter((row) => row.state === "warn");
    const busy = open.filter((row) => row.state !== "warn");
    const waiting = busy.filter((row) => row.state === "wait").length;
    return { open, done, warn, busy, waiting, failed };
  }, [bot, sessions]);
  const counts = {
    warn: rows.warn.length,
    failed: rows.failed.length,
    running: rows.busy.length - rows.waiting,
    waiting: rows.waiting,
    done: rows.done.length,
    today: rows.done.filter((row) => dayBucket(row.endedAt) === "오늘").length,
  };
  return { ...rows, counts };
}

export function botTaskParts({ warn, failed = 0, running, waiting, done, today }: BotTaskCounts) {
  const parts = [];
  if (warn > 0) parts.push({ label: "확인 필요", count: warn });
  if (failed > 0) parts.push({ label: "실패", count: failed });
  if (running > 0) parts.push({ label: "진행 중", count: running });
  if (waiting > 0) parts.push({ label: "대기", count: waiting });
  if (parts.length) return parts;
  if (today > 0) return [{ label: "오늘 완료", count: today }];
  if (done > 0) return [{ label: "완료", count: done }];
  return [];
}

export function botTaskSummary(counts: BotTaskCounts) {
  return (
    botTaskParts(counts)
      .map(({ label, count }) => `${label} ${count}`)
      .join(" · ") || "열린 task 없음"
  );
}

export function BotFlowsLive({
  sessionId,
  embedded = false,
  onOpenFull,
}: { sessionId: string; embedded?: boolean; onOpenFull?: () => void }) {
  const data = useBotViewOfChat(sessionId);
  const bot = data.bot;
  const workbench = useWorkbench();
  const { open, done, warn, failed, busy, counts } = useBotTaskRows(data);
  const [hide, setHide] = useStored(HIDE_KEY);
  const hidden = !embedded && hide === "1";
  const [showDone, setShowDone] = useState(false);
  const [picked, setPicked] = useState("");
  if (!bot || (!embedded && !open.length && !failed.length && !counts.today)) return null;
  const toggleHidden = () => setHide(hidden ? "0" : "1");
  const openFull = () => {
    showTaskPanel({ botId: bot.id });
    workbench.open("tasks");
    onOpenFull?.();
  };
  const all = [...open, ...failed, ...done];
  const row = (r: TaskRow, flat = false) => (
    <TaskLine
      key={r.id}
      row={flat ? { ...r, depth: 0 } : r}
      all={all}
      sessions={data.sessions}
      open={picked === r.id}
      onToggle={() => setPicked((p) => (p === r.id ? "" : r.id))}
    />
  );
  return (
    <section className="bot-tasklist" aria-label="task">
      <div className="bot-tasklist-head">
        <strong>task</strong>
        <span>{botTaskSummary(counts)}</span>
        <span className="bot-tasklist-space" />
        <Button size="sm" variant="ghost" onClick={openFull}>
          크게 보기
        </Button>
        {!embedded && (
          <Button size="sm" variant="ghost" aria-expanded={!hidden} onClick={toggleHidden}>
            {hidden ? "펼치기" : "접기"}
            <ChevronDown size={14} className={hidden ? "" : "bot-tasklist-flip"} aria-hidden />
          </Button>
        )}
      </div>
      {!hidden && (
        <>
          {!open.length && !failed.length && !done.length && (
            <p className="bot-tasklist-empty">열린 task가 없어요.</p>
          )}
          <FailedTasks rows={failed} bot={bot} onReply={onOpenFull} />
          {warn.map((r) => row(r, true))}
          {busy.map((r) => row(r))}
          {done.length > 0 && (
            <Fold
              className="bot-tasklist-fold"
              open={showDone}
              onOpenChange={setShowDone}
              title={
                <>
                  완료 {done.length}
                  {counts.today ? ` · 오늘 ${counts.today}` : ""}
                </>
              }
            >
              {done.slice(0, 5).map((r) => row(r, true))}
              {done.length > 5 && (
                <Button variant="ghost" size="xs" onClick={openFull}>
                  나머지 {done.length - 5}개는 크게 보기에서
                </Button>
              )}
            </Fold>
          )}
        </>
      )}
    </section>
  );
}
const HIDE_KEY = "t2e.bot-flows-hidden";

export function TaskLine({
  row,
  all,
  sessions,
  open,
  onToggle,
}: { row: TaskRow; all: TaskRow[]; sessions: Session[]; open: boolean; onToggle: () => void }) {
  const session = row.sessionId ? sessionIndex(sessions).get(row.sessionId) : undefined;
  const start = row.createdAt ? Date.parse(row.createdAt) : Number.NaN;
  const running = isOpen(row.state);
  const now = useNow(30000, running);
  const end = running ? now : Date.parse(session?.updatedAt || "");
  const elapsed =
    session && Number.isFinite(start) && Number.isFinite(end)
      ? duration(Math.max(0, end - start))
      : "";
  const flow = open ? trail(row, all) : "";
  const progress = useTaskProgress(row.sessionId, running);
  const doing = progressLine(progress) || row.now;
  return (
    <div className={`task-line${open ? " is-open" : ""}`}>
      <Item
        size="sm"
        type="button"
        className="task-line-row"
        aria-expanded={open}
        onClick={onToggle}
        style={{ paddingLeft: row.depth ? `${12 + row.depth * 16}px` : undefined }}
      >
        <StatusBadge tone={stateTone[row.state]}>{stateLabel[row.state]}</StatusBadge>
        <span className="task-line-text">
          {row.depth > 0 && (
            <span className="task-line-branch" aria-hidden>
              └
            </span>
          )}
          <b title={row.title}>{row.title}</b>
          <span className="flex min-w-0 flex-wrap">
            {session ? (
              <TaskModelChip session={session} stage={row.stage} />
            ) : (
              <small>{row.stage}</small>
            )}
          </span>
          {running && session && (
            <small title={doing}>
              {doing}
              {!!progress?.steps && ` · ${progress.steps}단계째`}
            </small>
          )}
        </span>
        {elapsed && <small className="task-line-time">{elapsed}</small>}
      </Item>
      {open && (
        <div className="task-line-detail">
          {flow && <p className="task-line-flow">{flow}</p>}
          <p>
            <b>지금:</b> {doing}
          </p>
          {session && (
            <div className="task-line-actions">
              <OpenProjectFolder project={session.projectId} thread={session.id} />
              <Button
                size="sm"
                variant="outline"
                onClick={() => openCaptureSource({ sessionId: session.id, messageId: "" })}
              >
                {row.state === "warn" ? "확인하러 가기" : "task 대화 열기"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
