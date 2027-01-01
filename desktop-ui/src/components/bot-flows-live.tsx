import { type Text, useText } from "@/features/organizations/language";
import { type BotView, duration, sessionIndex, useBotViewOfChat } from "@/lib/bots";
import { openCaptureSource } from "@/lib/capture-records";
import { taskModel, tierLabel } from "@/lib/model-tiers";
import { useStored } from "@/lib/stored";
import { useTaskViewOnly } from "@/lib/task-access";
import {
  type TaskRow,
  dayBucket,
  isLeft,
  isOpen,
  noTasks,
  planGroups,
  stateLabel,
  stateTone,
  taskRows,
  trail,
} from "@/lib/task-list";
import { progressLine } from "@/lib/task-now";
import { showTaskPanel } from "@/lib/task-panel";
import { currentText } from "@/lib/translation";
import { useAction } from "@/lib/use-action";
import { useNow } from "@/lib/use-now";
import { useTaskProgress } from "@/lib/use-task-progress";
import { type Session, call } from "@/lib/workspace";
import { ChevronDown } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { useMemo, useState } from "react";
import { TaskModelChip } from "./bot-task-board";
import { FailedTasks } from "./failed-tasks";
import { OpenProjectFolder } from "./project-folders";
import { PlanHeader } from "./task-plan-header";
import { Fold } from "./ui/accordion";
import { Button } from "./ui/button";
import { ErrorLine } from "./ui/error-line";
import { Item } from "./ui/rows";
import { StatusBadge } from "./ui/status-badge";
import { useWorkbench } from "./workbench";
import "./bots.css";

export type BotTaskCounts = {
  warn: number;
  failed?: number;
  running: number;
  waiting: number;
  left?: number;
  done: number;
  today: number;
};

export function useBotTaskRows({ bot, sessions }: BotView) {
  const t = useText();
  const rows = useMemo(() => {
    const { open, failed, left, done } = bot ? taskRows(bot, sessions, t) : noTasks;
    const warn = open.filter((row) => row.state === "warn");
    const busy = open.filter((row) => row.state !== "warn");
    const waiting = busy.filter((row) => row.state === "wait").length;
    return { open, done, warn, busy, waiting, failed, left };
  }, [bot, sessions, t]);
  const counts = {
    warn: rows.warn.length,
    failed: rows.failed.length,
    running: rows.busy.length - rows.waiting,
    waiting: rows.waiting,
    left: rows.left.length,
    done: rows.done.length,
    today: rows.done.filter((row) => dayBucket(row.endedAt) === "today").length,
  };
  return { ...rows, counts };
}

export function botTaskParts(
  { warn, failed = 0, running, waiting, left = 0, done, today }: BotTaskCounts,
  t: Text = currentText(),
) {
  const parts = [];
  if (warn > 0) parts.push({ label: t("Needs attention", "확인 필요"), count: warn });
  if (failed > 0) parts.push({ label: t("Failed", "실패"), count: failed });
  if (running > 0) parts.push({ label: t("In progress", "진행 중"), count: running });
  if (waiting > 0) parts.push({ label: t("Waiting", "대기"), count: waiting });
  if (left > 0) parts.push({ label: t("Left over", "남은 일"), count: left });
  if (parts.length) return parts;
  if (today > 0) return [{ label: t("Done today", "오늘 완료"), count: today }];
  if (done > 0) return [{ label: t("Done", "완료"), count: done }];
  return [];
}

export function botTaskSummary(counts: BotTaskCounts, t: Text = currentText()) {
  return (
    botTaskParts(counts, t)
      .map(({ label, count }) => `${label} ${count}`)
      .join(" · ") || t("No open tasks", "열린 task 없음")
  );
}

export function BotFlowsLive({
  sessionId,
  projectId,
  embedded = false,
  onOpenFull,
}: { sessionId: string; projectId?: string; embedded?: boolean; onOpenFull?: () => void }) {
  const t = useText();
  const data = useBotViewOfChat(sessionId, projectId);
  const bot = data.bot;
  const workbench = useWorkbench();
  const { open, done, warn, failed, busy, left, counts } = useBotTaskRows(data);
  const [hide, setHide] = useStored(HIDE_KEY);
  const hidden = !embedded && hide === "1";
  const [showDone, setShowDone] = useState(false);
  const [showLeft, setShowLeft] = useState(true);
  const [picked, setPicked] = useState("");
  if (!bot || (!embedded && !open.length && !failed.length && !left.length && !counts.today))
    return null;
  const toggleHidden = () => setHide(hidden ? "0" : "1");
  const openFull = () => {
    if (projectId) showTaskPanel({ projectId, from: sessionId });
    else showTaskPanel({ botId: bot.id, from: sessionId });
    workbench.open("tasks");
    onOpenFull?.();
  };
  const all = [...open, ...failed, ...left, ...done];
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
  const parts = botTaskParts(counts, t);
  return (
    <section className="bot-tasklist" aria-label={t("Tasks", "task")}>
      <div className="bot-tasklist-head">
        <strong>{t("Tasks", "task")}</strong>
        {parts.length ? (
          <span className="bot-tasklist-stats">
            {parts.map(({ label, count }) => (
              <span key={label} className="bot-tasklist-stat">
                <span>{label}</span>
                <span className="bot-tasklist-count">{count}</span>
              </span>
            ))}
          </span>
        ) : (
          <span>{t("No open tasks", "열린 task 없음")}</span>
        )}
        <span className="bot-tasklist-space" />
        <Button size="sm" variant="ghost" onClick={openFull}>
          {t("Full view", "크게 보기")}
        </Button>
        {!embedded && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={hidden ? t("Expand", "펼치기") : t("Collapse", "접기")}
            title={hidden ? t("Expand", "펼치기") : t("Collapse", "접기")}
            aria-expanded={!hidden}
            onClick={toggleHidden}
          >
            <ChevronDown className={hidden ? "" : "bot-tasklist-flip"} aria-hidden />
          </Button>
        )}
      </div>
      {!hidden && (
        <>
          {!open.length && !failed.length && !left.length && !done.length && (
            <p className="bot-tasklist-empty">{t("No open tasks.", "열린 task가 없어요.")}</p>
          )}
          <FailedTasks rows={failed} bot={bot} onReply={onOpenFull} />
          <OpenTaskLines rows={[...warn, ...busy]} line={(r) => row(r, r.state === "warn")} />
          {left.length > 0 && (
            <Fold
              className="bot-tasklist-fold bot-tasklist-left"
              open={showLeft}
              onOpenChange={setShowLeft}
              title={
                <span className="bot-tasklist-fold-title">
                  <span>{t("Left over", "남은 일")}</span>
                  <span className="bot-tasklist-count">{left.length}</span>
                </span>
              }
            >
              {left.map((r) => row(r, true))}
            </Fold>
          )}
          {done.length > 0 && (
            <Fold
              className="bot-tasklist-fold"
              open={showDone}
              onOpenChange={setShowDone}
              title={
                <span className="bot-tasklist-fold-title">
                  <span>{t("Done", "완료")}</span>
                  <span className="bot-tasklist-count">{done.length}</span>
                  {counts.today ? (
                    <>
                      <span aria-hidden>·</span>
                      <span>{t("Today", "오늘")}</span>
                      <span className="bot-tasklist-count">{counts.today}</span>
                    </>
                  ) : null}
                </span>
              }
            >
              {done.slice(0, 5).map((r) => row(r, true))}
              {done.length > 5 && (
                <Button variant="ghost" size="xs" onClick={openFull}>
                  {t("{count} more in Full view", "나머지 {count}개는 크게 보기에서", {
                    count: done.length - 5,
                  })}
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

function rowBadgeLabel(t: Text, row: TaskRow, session?: Session): string {
  if (row.state !== "run") return stateLabel(t, row.state);
  const tier = session ? tierLabel(t, taskModel(session).tier) : undefined;
  return tier || row.stage || stateLabel(t, row.state);
}

export function TaskLine({
  row,
  all,
  sessions,
  open,
  onToggle,
}: { row: TaskRow; all: TaskRow[]; sessions: Session[]; open: boolean; onToggle: () => void }) {
  const t = useText();
  const session = row.sessionId ? sessionIndex(sessions).get(row.sessionId) : undefined;
  const start = row.createdAt ? Date.parse(row.createdAt) : Number.NaN;
  const running = isOpen(row.state);
  const now = useNow(30000, running);
  const end = running ? now : Date.parse(session?.updatedAt || "");
  const elapsed =
    session && Number.isFinite(start) && Number.isFinite(end)
      ? duration(t, Math.max(0, end - start))
      : "";
  const flow = open ? trail(row, all, t) : "";
  const progress = useTaskProgress(row.sessionId, running);
  const doing = session?.waitingForFeature ? row.now : progressLine(t, progress) || row.now;
  const isChild = row.depth > 0;
  const leftover = isLeft(row.state);
  const showsLine = running || leftover || row.state === "settled";
  const badgeText = rowBadgeLabel(t, row, session);
  const indentPx = isChild ? 50 + Math.min(row.depth, 3) * 14 : undefined;
  return (
    <div className={`task-line${open ? " is-open" : ""}${isChild ? " is-child" : ""}`}>
      <Item
        size="sm"
        type="button"
        className="task-line-row"
        aria-expanded={open}
        onClick={onToggle}
        style={{ paddingLeft: indentPx ? `${indentPx}px` : undefined }}
      >
        <StatusBadge tone={stateTone[row.state]}>{badgeText}</StatusBadge>
        <span className="task-line-text">
          <b title={row.title}>{row.title}</b>
          <span className="task-line-meta">
            {row.branch && (
              <small className="task-line-branch" title={row.branch}>
                {row.branch} ·{" "}
              </small>
            )}
            {session ? <TaskModelChip session={session} modelOnly /> : <small>{row.stage}</small>}
            {running && !!progress?.steps && (
              <span className="task-step-chip">
                {t("Step {count}", "{count}단계째", { count: progress.steps })}
              </span>
            )}
          </span>
          {showsLine && session && doing && (
            <small className="task-line-doing" title={doing}>
              {doing}
            </small>
          )}
        </span>
        {elapsed && <small className="task-line-time">{elapsed}</small>}
      </Item>
      {open && (
        <div className="task-line-detail">
          {flow && <p className="task-line-flow">{flow}</p>}
          <RowDetail row={row} doing={doing} />
          {session && (
            <div className="task-line-actions">
              <OpenProjectFolder
                label={t("Open folder", "폴더 열기")}
                project={session.projectId}
                thread={session.id}
              />
              <Button
                size="sm"
                variant="outline"
                onClick={() => openCaptureSource({ sessionId: session.id, messageId: "" })}
              >
                {row.state === "warn" ? t("Review", "확인하기") : t("Open chat", "대화 열기")}
              </Button>
              {leftover && <DropLeftover sessionId={session.id} />}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RowDetail({ row, doing }: { row: TaskRow; doing: string }) {
  const t = useText();
  if (isLeft(row.state)) return <LeftItems row={row} />;
  if (row.state === "settled") return <p>{doing}</p>;
  return (
    <p>
      <b>{t("Now:", "지금:")}</b> {doing}
    </p>
  );
}

function LeftItems({ row }: { row: TaskRow }) {
  const t = useText();
  const items = row.left ?? [];
  const more = (row.leftCount ?? items.length) - items.length;
  if (row.state === "unreported")
    return <p>{t("It ended without a report.", "결과 보고 없이 끝났어요.")}</p>;
  return (
    <>
      <p>
        {row.state === "unchecked" ? (
          t(
            "It was reported as done, with these left unchecked.",
            "완료라고 보고했지만 아래는 확인하지 못했다고 적었어요.",
          )
        ) : (
          <b>{t("Left over", "남은 일")}</b>
        )}
      </p>
      <ul className="task-line-left">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
        {more > 0 && <li>{t("and {count} more", "외 {count}개", { count: more })}</li>}
      </ul>
    </>
  );
}

function DropLeftover({ sessionId }: { sessionId: string }) {
  const t = useText();
  const viewOnly = useTaskViewOnly();
  const { busy, error, run } = useAction("");
  if (viewOnly) return null;
  const drop = () =>
    void run(
      () => call("manage_session", { sessionId, settled: true }),
      () => t("Could not drop the leftover work.", "남은 일을 그만두지 못했어요."),
    );
  return (
    <>
      <Button size="sm" variant="outline" disabled={busy} onClick={drop}>
        {t("Drop it", "그만하기")}
      </Button>
      <ErrorLine>{error}</ErrorLine>
    </>
  );
}

export function OpenTaskLines({
  rows,
  line,
}: { rows: TaskRow[]; line: (row: TaskRow) => ReactNode }) {
  return planGroups(rows, (r) => r.planId).map((group) => (
    <Fragment key={group[0].id}>
      {group[0].planId && <PlanHeader row={group[0]} />}
      {group.map((r) => line(r))}
    </Fragment>
  ));
}
