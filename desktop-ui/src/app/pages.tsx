import type { Task } from "@/app/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UsageCard, UsageOverview } from "@/components/usage-panel";
import type { UsageReport } from "@/lib/usage";
import { Check, ChevronRight, Info, MessageSquare, Plus } from "lucide-react";
import { useState } from "react";
import { Item } from "../components/ui/rows";

export function TasksPage({
  tasks,
  onTask,
  onNew,
}: { tasks: Task[]; onTask: (task: Task) => void; onNew: () => void }) {
  const [filter, setFilter] = useState<"all" | "draft" | "done">("all");
  const filtered = tasks.filter((t) => filter === "all" || t.state === filter);
  const list = !filtered.length ? (
    <div className="empty-tasks">
      <div className="empty-stack">
        <MessageSquare size={24} strokeWidth={1.4} />
      </div>
      <h3>{filter === "done" ? "완료한 요청 없음" : "저장된 요청 없음"}</h3>
    </div>
  ) : (
    <div className="task-list">
      {filtered.map((t) => (
        <Item key={t.id} className="task-row" onClick={() => onTask(t)}>
          <span className={`task-status-icon ${t.state}`}>
            {t.state === "done" ? <Check size={16} /> : <MessageSquare size={16} />}
          </span>
          <div>
            <strong>{t.text}</strong>
            <span>
              <i className={`org-dot ${t.org}`} />
              {t.org}
              <b>·</b>
              {t.agent}
              <b>·</b>
              {new Date(t.createdAt).toLocaleDateString("ko-KR")}
            </span>
          </div>
          <Badge variant="secondary">{t.state === "done" ? "완료 표시" : "저장된 요청"}</Badge>
          <ChevronRight size={15} />
        </Item>
      ))}
    </div>
  );
  return (
    <>
      <div className="page-actions">
        <Tabs value={filter} onValueChange={(value) => setFilter(value as typeof filter)}>
          <TabsList aria-label="걸러 보기">
            {(
              [
                ["all", "전체"],
                ["draft", "저장된 요청"],
                ["done", "완료 표시"],
              ] as const
            ).map(([value, label]) => (
              <TabsTrigger key={value} value={value}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <Button onClick={() => onNew()}>
          <Plus size={15} />새 요청
        </Button>
      </div>
      <section className="panel task-page">{list}</section>
      <p className="page-footnote">
        저장된 요청입니다. 실제 실행과 대화는 프로젝트에서 확인하세요.
      </p>
    </>
  );
}

export function UsageInfo() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="usage-info-trigger"
          aria-label="사용량 집계 안내"
        >
          <Info size={18} strokeWidth={1.6} />
        </Button>
      </PopoverTrigger>

      <PopoverContent
        className="usage-info-popover"
        side="bottom"
        align="start"
        sideOffset={8}
        collisionPadding={16}
        aria-label="사용량 집계 안내"
      >
        <strong>오늘의 사용량 · 전체 계정</strong>
        <p>구독 사용량은 API 단가로 환산한 값이며 실제 청구액이 아닙니다.</p>
        <p>영상·음악 API의 실제 지출은 연결 후 별도로 집계합니다.</p>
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
  return (
    <section className="usage-history">
      <h2>토큰 사용 기록</h2>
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
