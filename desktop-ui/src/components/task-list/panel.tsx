import { type Text, useText } from "@/features/organizations/language";
import { useBotView, useSyncedProjects } from "@/lib/bots";

import {
  type DayBucket,
  type TaskRow,
  dayBucket,
  dayBucketLabel,
  noTasks,
  taskRows,
} from "@/lib/task-list";
import { useTaskPanelTarget } from "@/lib/task-panel";
import { useMemo, useState } from "react";
import { OpenTaskLines, TaskLine } from "../bot-flows-live";
import { FailedTasks } from "../failed-tasks";
import { Input } from "../ui/input";
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs";
type Filter = "open" | "done" | "all";
function getEmptyMessage(t: Text, query: string, filter: Filter) {
  if (query) return t("No matching tasks.", "찾는 task가 없어요.");
  return filter === "open"
    ? t("No tasks in progress.", "진행 중인 task가 없어요.")
    : t("No tasks.", "task가 없어요.");
}

function groupByDay(shownDone: TaskRow[]) {
  const days: [DayBucket, TaskRow[]][] = [];
  for (const r of shownDone) {
    const d = dayBucket(r.endedAt);
    const last = days.at(-1);
    if (last?.[0] === d) last[1].push(r);
    else days.push([d, [r]]);
  }
  return days;
}

const NO_TARGET: { botId?: string; projectId?: string } = {};
export function TaskPanel({
  scope = "",
  projectId,
  sessionId,
  botId,
}: { scope?: string; projectId?: string; sessionId?: string; botId?: string } = {}) {
  const asked = useTaskPanelTarget();
  const [, kind, place, thread] = scope.split(":");
  const here = sessionId || thread || "";
  const placed = !!(scope || projectId || botId || sessionId);
  const target = !placed || asked.from === here ? asked : NO_TARGET;
  const fallback = kind === "project" ? place : projectId;
  const data = useBotView(
    target.botId || (target.projectId || fallback ? "" : botId) || "",
    target.projectId || (!target.botId ? fallback : undefined),
    sessionId || thread,
  );
  const bot = data.bot;
  const projects = useSyncedProjects();
  const t = useText();
  const { open, failed, left, done } = useMemo(
    () => (bot ? taskRows(bot, data.sessions, t) : noTasks),
    [bot, data.sessions, t],
  );
  const [filter, setFilter] = useState<Filter>("open");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState("");
  if (!bot)
    return (
      <p className="task-panel-empty">
        {t(
          'Press "Full view" on the task list in a bot chat to see it here.',
          '봇 대화의 task 목록에서 "크게 보기"를 누르면 여기에 나와요.',
        )}
      </p>
    );
  const all = [...open, ...failed, ...left, ...done];
  const q = query.trim().toLowerCase();
  const match = (r: TaskRow) =>
    !q ||
    `${r.title} ${r.stage} ${r.branch || ""} ${r.planTitle || ""} ${projects.find((p) => p.id === r.projectId)?.name || ""}`
      .toLowerCase()
      .includes(q);
  const shownOpen = filter === "done" ? [] : open.filter(match);
  const shownFailed = filter === "done" ? [] : failed.filter(match);
  const shownLeft = filter === "done" ? [] : left.filter(match);
  const shownDone = filter === "open" ? [] : done.filter(match);
  const line = (r: TaskRow, flat = false) => (
    <TaskLine
      key={r.id}
      row={flat || q ? { ...r, depth: 0 } : r}
      all={all}
      sessions={data.sessions}
      open={picked === r.id}
      onToggle={() => setPicked((p) => (p === r.id ? "" : r.id))}
    />
  );
  const days = groupByDay(shownDone);
  return (
    <div className="task-panel">
      <p className="task-panel-title">
        <strong>{bot.name}</strong> · {t("Tasks", "task")}
      </p>
      <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
        <TabsList aria-label={t("Filter tasks", "task 거르기")}>
          <TabsTrigger value="open">
            <span>{t("In progress", "진행 중")}</span>
            <span className="bot-tasklist-count">{open.length + left.length}</span>
          </TabsTrigger>
          <TabsTrigger value="done">
            <span>{t("Done", "완료")}</span>
            <span className="bot-tasklist-count">{done.length}</span>
          </TabsTrigger>
          <TabsTrigger value="all">
            <span>{t("All", "전체")}</span>
            <span className="bot-tasklist-count">{all.length}</span>
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <Input
        className="task-panel-search"
        type="search"
        placeholder={t(
          "Find tasks by title, stage, project, branch or plan",
          "task 찾기 (제목·단계·프로젝트·브랜치·계획)",
        )}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label={t("Find tasks", "task 찾기")}
      />
      <div className="task-panel-body">
        <FailedTasks rows={shownFailed} bot={bot} />
        {shownOpen.length > 0 && (
          <>
            {filter === "all" && (
              <p className="bot-tasklist-section">{t("In progress", "진행 중")}</p>
            )}
            {q ? (
              shownOpen.map((r) => line(r))
            ) : (
              <OpenTaskLines rows={shownOpen} line={(r) => line(r)} />
            )}
          </>
        )}
        {shownLeft.length > 0 && (
          <div className="bot-tasklist-left">
            <p className="bot-tasklist-section">{t("Left over", "남은 일")}</p>
            {shownLeft.map((r) => line(r, true))}
          </div>
        )}
        {days.map(([d, rows]) => (
          <div key={d}>
            <p className="bot-tasklist-section">{dayBucketLabel(t, d)}</p>
            {rows.map((r) => line(r, true))}
          </div>
        ))}
        {!shownOpen.length && !shownFailed.length && !shownLeft.length && !days.length && (
          <p className="task-panel-empty">{getEmptyMessage(t, q, filter)}</p>
        )}
      </div>
    </div>
  );
}
