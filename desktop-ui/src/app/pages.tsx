import type { Task } from "@/app/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UsageCard, UsageOverview } from "@/components/usage-panel";
import { type Text, useText } from "@/features/organizations/language";
import { formatDate } from "@/lib/format";
import type { UsageReport } from "@/lib/usage";
import { Check, ChevronRight, Info, MessageSquare, Plus } from "lucide-react";
import { useState } from "react";
import { Item } from "../components/ui/rows";

function taskFilters(t: Text) {
  return [
    { value: "all", label: t("All", "전체") },
    { value: "draft", label: t("Saved requests", "저장된 요청") },
    { value: "done", label: t("Marked done", "완료 표시") },
  ] as const;
}

export function TasksPage({
  tasks,
  onTask,
  onNew,
}: { tasks: Task[]; onTask: (task: Task) => void; onNew: () => void }) {
  const t = useText();
  const [filter, setFilter] = useState<"all" | "draft" | "done">("all");
  const filtered = tasks.filter((task) => filter === "all" || task.state === filter);
  const list = !filtered.length ? (
    <div className="empty-tasks">
      <div className="empty-stack">
        <MessageSquare size={24} strokeWidth={1.4} />
      </div>
      <h3>
        {filter === "done"
          ? t("No completed requests", "완료한 요청 없음")
          : t("No saved requests", "저장된 요청 없음")}
      </h3>
    </div>
  ) : (
    <div className="task-list">
      {filtered.map((task) => (
        <Item key={task.id} className="task-row" onClick={() => onTask(task)}>
          <span className={`task-status-icon ${task.state}`}>
            {task.state === "done" ? <Check size={16} /> : <MessageSquare size={16} />}
          </span>
          <div>
            <strong>{task.text}</strong>
            <span>
              <i className={`org-dot ${task.org}`} />
              {task.org}
              <b>·</b>
              {task.agent}
              <b>·</b>
              {formatDate(task.createdAt)}
            </span>
          </div>
          <Badge variant="secondary">
            {task.state === "done"
              ? t("Marked done", "완료 표시")
              : t("Saved request", "저장된 요청")}
          </Badge>
          <ChevronRight size={15} />
        </Item>
      ))}
    </div>
  );
  return (
    <>
      <div className="page-actions">
        <Tabs value={filter} onValueChange={(value) => setFilter(value as typeof filter)}>
          <TabsList aria-label={t("Filter", "걸러 보기")}>
            {taskFilters(t).map(({ value, label }) => (
              <TabsTrigger key={value} value={value}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <Button onClick={() => onNew()}>
          <Plus size={15} />
          {t("New request", "새 요청")}
        </Button>
      </div>
      <section className="panel task-page">{list}</section>
      <p className="page-footnote">
        {t(
          "These are saved requests. Check actual runs and chats in Projects.",
          "저장된 요청입니다. 실제 실행과 대화는 프로젝트에서 확인하세요.",
        )}
      </p>
    </>
  );
}

export function UsageInfo() {
  const t = useText();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="usage-info-trigger"
          aria-label={t("How usage is counted", "사용량 집계 안내")}
        >
          <Info />
        </Button>
      </PopoverTrigger>

      <PopoverContent
        className="usage-info-popover"
        side="bottom"
        align="start"
        sideOffset={8}
        collisionPadding={16}
        aria-label={t("How usage is counted", "사용량 집계 안내")}
      >
        <strong>{t("Today's usage · All accounts", "오늘의 사용량 · 전체 계정")}</strong>
        <p>
          {t(
            "Subscription usage is converted at API prices and is not your actual bill.",
            "구독 사용량은 API 단가로 환산한 값이며 실제 청구액이 아닙니다.",
          )}
        </p>
        <p>
          {t(
            "Actual spending on video and music APIs is counted separately once connected.",
            "영상·음악 API의 실제 지출은 연결 후 별도로 집계합니다.",
          )}
        </p>
      </PopoverContent>
    </Popover>
  );
}

export function UsageHistory({
  rows,
  report,
  loading,
  error,
  refresh,
}: {
  rows: UsageReport["rows"];
  report: UsageReport | null;
  loading: boolean;
  error: string;
  refresh: () => void;
}) {
  const t = useText();
  return (
    <section className="usage-history">
      <h2>{t("Token usage history", "토큰 사용 기록")}</h2>
      <div className="usage-page-cards">
        <UsageCard
          provider="claude"
          rows={rows}
          loading={loading}
          available={!!report?.claudeFound}
          onDetails={() =>
            document.getElementById("usage-detail")?.scrollIntoView({ behavior: "smooth" })
          }
        />
        <UsageCard
          provider="codex"
          rows={rows}
          loading={loading}
          available={!!report?.codexFound}
          onDetails={() =>
            document.getElementById("usage-detail")?.scrollIntoView({ behavior: "smooth" })
          }
        />
      </div>
      <div id="usage-detail">
        <UsageOverview expanded report={report} loading={loading} error={error} refresh={refresh} />
      </div>
    </section>
  );
}
