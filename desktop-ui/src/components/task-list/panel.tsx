import { useText } from "@/features/organizations/language";
import { type BotRow, useBotView, useSyncedProjects } from "@/lib/bots";
import type { Plan } from "@/lib/plan-view";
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
import { TaskLine } from "../bot-flows-live";
import { FailedTasks } from "../failed-tasks";
import { Input } from "../ui/input";
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs";
type Filter = "open" | "done" | "all";
function getEmptyMessage(query: string, filter: Filter) {
  if (query) return "찾는 task가 없어요.";
  return filter === "open" ? "진행 중인 task가 없어요." : "task가 없어요.";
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

export function TaskPanel() {
  const target = useTaskPanelTarget();
  const data = useBotView(target.botId || "");
  const bot = data.bot;
  const projects = useSyncedProjects();
  const t = useText();
  const { open, failed, done } = useMemo(
    () => (bot ? taskRows(bot as BotRow & { plans?: Plan[] }, data.sessions, t) : noTasks),
    [bot, data.sessions, t],
  );
  const [filter, setFilter] = useState<Filter>("open");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState("");
  if (!bot)
    return (
      <p className="task-panel-empty">
        봇 대화의 task 목록에서 "크게 보기"를 누르면 여기에 나와요.
      </p>
    );
  const all = [...open, ...failed, ...done];
  const q = query.trim().toLowerCase();
  const match = (r: TaskRow) =>
    !q ||
    `${r.title} ${r.stage} ${projects.find((p) => p.id === r.projectId)?.name || ""}`
      .toLowerCase()
      .includes(q);
  const shownOpen = filter === "done" ? [] : open.filter(match);
  const shownFailed = filter === "done" ? [] : failed.filter(match);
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
        <strong>{bot.name}</strong> · task
      </p>
      <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
        <TabsList aria-label="task 거르기">
          <TabsTrigger value="open">
            <span>진행 중</span>
            <span className="bot-tasklist-count">{open.length}</span>
          </TabsTrigger>
          <TabsTrigger value="done">
            <span>완료</span>
            <span className="bot-tasklist-count">{done.length}</span>
          </TabsTrigger>
          <TabsTrigger value="all">
            <span>전체</span>
            <span className="bot-tasklist-count">{all.length}</span>
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <Input
        className="task-panel-search"
        type="search"
        placeholder="task 찾기 (제목·단계·프로젝트)"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label="task 찾기"
      />
      <div className="task-panel-body">
        <FailedTasks rows={shownFailed} bot={bot} />
        {shownOpen.length > 0 && (
          <>
            {filter === "all" && <p className="bot-tasklist-section">진행 중</p>}
            {shownOpen.map((r) => line(r))}
          </>
        )}
        {days.map(([d, rows]) => (
          <div key={d}>
            <p className="bot-tasklist-section">{dayBucketLabel(t, d)}</p>
            {rows.map((r) => line(r, true))}
          </div>
        ))}
        {!shownOpen.length && !shownFailed.length && !days.length && (
          <p className="task-panel-empty">{getEmptyMessage(q, filter)}</p>
        )}
      </div>
    </div>
  );
}
