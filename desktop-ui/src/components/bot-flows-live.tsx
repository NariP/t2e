import { type BotRow, duration, sessionIndex, useBotViewOfChat } from "@/lib/bots";
import { openCaptureSource } from "@/lib/capture-records";
import type { Plan } from "@/lib/plan-view";
import { useStored } from "@/lib/stored";
import {
  type TaskRow,
  dayBucket,
  isOpen,
  stateLabel,
  stateTone,
  taskRows,
  trail,
} from "@/lib/task-list";
import { showTaskPanel } from "@/lib/task-panel";
import { useNow } from "@/lib/use-now";
import type { Session } from "@/lib/workspace";
import { ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import { TaskModelChip } from "./bot-task-board";
import { Fold } from "./ui/accordion";
import { Button } from "./ui/button";
import { Item } from "./ui/rows";
import { StatusBadge } from "./ui/status-badge";
import { useWorkbench } from "./workbench";
import "./bots.css";

const summary = (parts: string[], empty: string) => parts.filter(Boolean).join(" · ") || empty;
export function BotFlowsLive({ sessionId }: { sessionId: string }) {
  const data = useBotViewOfChat(sessionId);
  const bot = data.bot;
  const workbench = useWorkbench();
  const { open, done } = useMemo(
    () =>
      bot ? taskRows(bot as BotRow & { plans?: Plan[] }, data.sessions) : { open: [], done: [] },
    [bot, data.sessions],
  );
  const [hide, setHide] = useStored(HIDE_KEY);
  const hidden = hide === "1";
  const [showDone, setShowDone] = useState(false);
  const [picked, setPicked] = useState("");
  const today = done.filter((r) => dayBucket(r.endedAt) === "오늘");
  if (!bot || (!open.length && !today.length)) return null;
  const toggleHidden = () => setHide(hidden ? "0" : "1");
  const warn = open.filter((r) => r.state === "warn");
  const busy = open.filter((r) => r.state !== "warn");
  const running = busy.filter((r) => r.state !== "wait").length;
  const waiting = busy.length - running;
  const all = [...open, ...done];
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
        <span>
          {summary(
            [
              warn.length ? `확인 필요 ${warn.length}` : "",
              running ? `진행 중 ${running}` : "",
              waiting ? `대기 ${waiting}` : "",
            ],
            `오늘 완료 ${today.length}`,
          )}
        </span>
        <span className="bot-tasklist-space" />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            showTaskPanel({ botId: bot.id });
            workbench.open("tasks");
          }}
        >
          크게 보기
        </Button>
        <Button size="sm" variant="ghost" aria-expanded={!hidden} onClick={toggleHidden}>
          {hidden ? "펼치기" : "접기"}
          <ChevronDown size={14} className={hidden ? "" : "bot-tasklist-flip"} aria-hidden />
        </Button>
      </div>
      {!hidden && (
        <>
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
                  {today.length ? ` · 오늘 ${today.length}` : ""}
                </>
              }
            >
              {done.slice(0, 5).map((r) => row(r, true))}
              {done.length > 5 && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    showTaskPanel({ botId: bot.id });
                    workbench.open("tasks");
                  }}
                >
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
          <b>{row.title}</b>
          {row.stage && <small>{row.stage}</small>}
        </span>
        {elapsed && <small className="task-line-time">{elapsed}</small>}
      </Item>
      {open && (
        <div className="task-line-detail">
          {flow && <p className="task-line-flow">{flow}</p>}
          <p>
            <b>지금:</b> {row.now}
          </p>
          {session && (
            <div className="task-line-actions">
              <TaskModelChip session={session} />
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
