import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { openCapture, useCaptureRecords } from "@/lib/capture-records";
import { hidesOrg, useHide } from "@/lib/hide-mode";
import { noticeLink } from "@/lib/inbox-notice-map";
import type { PendingProposal } from "@/lib/ipc.generated";
import { dateKey, inPeriod, periodRange } from "@/lib/journal-view";
import type { OpenThreadItem } from "@/lib/open-threads";
import { useNow } from "@/lib/use-now";
import { remoteWorkspace } from "@/lib/workspace";
import { Plus } from "lucide-react";
import { useMemo } from "react";
import { CountBadge } from "./count-badge";
import { TodaySuggestionsSection } from "./today-suggestions";
import { Button } from "./ui/button";
import { Pressable } from "./ui/rows";
import { useThreadActions } from "./use-thread-actions";
import "./today-brief-list.css";

const sourceLabels = (t: Text): Record<string, string> => ({
  journal: t("Journal", "일지"),
  notice: t("Notification reply", "알림 답장"),
  routine: t("Reminder", "리마인더"),
  job: t("Delegated task", "위임 작업"),
});

function deadline(t: Text, raw: string | null | undefined, now: number) {
  const value = raw?.trim() || "";
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const time = Date.parse(dateOnly ? `${value}T23:59:59.999` : value);
  if (!Number.isFinite(time))
    return { time: Number.POSITIVE_INFINITY, label: t("No deadline", "기한 없음") };
  const day = dateKey(new Date(time));
  const short = day.slice(5).replace("-", "/");
  if (time < now) return { time, label: t("{date} overdue", "{date} 지남", { date: short }) };
  if (day === dateKey(new Date(now))) return { time, label: t("Today", "오늘") };
  return { time, label: short };
}

export function useTodayTasks(openThreads: OpenThreadItem[]) {
  const t = useText();
  const { entries, error } = useCaptureRecords();
  const hide = useHide();
  const now = useNow(60000);
  const tasks = useMemo(() => {
    const range = periodRange(dateKey(new Date(now)), "day");
    const merged = new Map<string, OpenThreadItem>();
    for (const item of openThreads) {
      if (!hidesOrg(hide, item.org)) merged.set(`${item.sourceKind}:${item.sourceId}`, item);
    }
    for (const entry of entries) {
      if (entry.kind !== "todo" || hidesOrg(hide, entry.org)) continue;
      const id = `journal:${entry.id}`;
      if (entry.done) {
        merged.delete(id);
        continue;
      }
      if (!inPeriod(entry, range)) continue;
      const thread = merged.get(id);
      merged.set(id, {
        id,
        org: entry.org,
        sourceKind: "journal",
        sourceId: entry.id,
        sourceRef: "",
        title: entry.title,
        ...thread,
        dueAt: thread?.dueAt ?? entry.date,
      });
    }
    return Array.from(merged.values(), (item) => ({
      item,
      due: deadline(t, item.dueAt, now),
    })).sort((a, b) => a.due.time - b.due.time);
  }, [openThreads, entries, hide, now, t]);
  return { tasks, error };
}

type TaskListProps = {
  tasks: ReturnType<typeof useTodayTasks>["tasks"];
  suggestions: string[];
  pendingProposals?: PendingProposal[];
  sessionId?: string;
  error: string;
  readOnly: boolean;
  refresh: () => void;
  close: () => void;
};

function TaskTitle({ item, open }: { item: OpenThreadItem; open: () => void }) {
  if (item.sourceKind === "job")
    return (
      <span className="brief-title" title={item.title}>
        {item.title}
      </span>
    );
  if (remoteWorkspace && item.sourceKind === "notice") {
    const url = noticeLink("", item.sourceRef);
    if (!url) return <span className="brief-title">{item.title}</span>;
    return (
      <a className="brief-title" href={url} target="_blank" rel="noopener noreferrer">
        {item.title}
      </a>
    );
  }
  return (
    <Pressable type="button" className="brief-title" title={item.title} onClick={open}>
      {item.title}
    </Pressable>
  );
}

export function TodayBriefList({
  tasks,
  suggestions,
  pendingProposals,
  sessionId,
  error,
  readOnly,
  refresh,
  close,
}: TaskListProps) {
  const t = useText();
  const sources = sourceLabels(t);
  const { threadBusy, threadError, openSource, updateThread } = useThreadActions(
    refresh,
    close,
    readOnly,
  );
  const message = threadError || error;
  return (
    <div className="brief-list">
      <section className="brief-section" aria-label={t("To-do", "할 일")}>
        <header>
          <h3>{t("To-do", "할 일")}</h3>
          <CountBadge count={tasks.length} />
          {!readOnly && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                close();
                openCapture({ view: "todo" });
              }}
            >
              <Plus size={13} aria-hidden="true" />
              {t("Add", "추가")}
            </Button>
          )}
        </header>
        <ErrorLine>{message}</ErrorLine>
        {!tasks.length && !message && (
          <p className="muted">
            {t("Nothing to take care of right now.", "지금 챙길 일이 없어요.")}
          </p>
        )}
        <ul>
          {tasks.map(({ item, due }) => {
            const canUpdate =
              !readOnly && ["journal", "routine", "notice"].includes(item.sourceKind);
            return (
              <li className="brief-row" key={`${item.sourceKind}:${item.sourceId}`}>
                <span className="brief-label">{sources[item.sourceKind] ?? item.sourceKind}</span>
                <TaskTitle item={item} open={() => openSource(item)} />
                <span className="brief-meta" title={item.dueAt ?? undefined}>
                  {due.label}
                </span>
                {canUpdate && (
                  <span className="brief-actions">
                    {item.sourceRef && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="brief-extra"
                        disabled={!!threadBusy}
                        aria-label={t("Archive {title}", "{title} 보관", { title: item.title })}
                        onClick={() => void updateThread(item, "archive")}
                      >
                        {t("Archive", "보관")}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={!!threadBusy}
                      aria-label={t("Mark {title} done", "{title} 완료", { title: item.title })}
                      onClick={() => void updateThread(item, "complete")}
                    >
                      {t("Done", "완료")}
                    </Button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      {pendingProposals && (
        <TodaySuggestionsSection
          items={pendingProposals}
          sessionId={sessionId}
          readOnly={readOnly}
          onRefresh={refresh}
          onOpened={close}
        />
      )}
      {!pendingProposals && suggestions.length > 0 && (
        <section className="brief-section" aria-label={t("Suggestions", "제안")}>
          <header>
            <h3>{t("Suggestions", "제안")}</h3>
            <CountBadge count={suggestions.length} />
          </header>
          {suggestions.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </section>
      )}
    </div>
  );
}
