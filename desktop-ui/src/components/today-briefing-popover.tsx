import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { type Notice, useInbox } from "@/lib/inbox-store";
import type { PendingProposal } from "@/lib/ipc.generated";
import type { OpenThreadItem } from "@/lib/open-threads";
import { call } from "@/lib/workspace";
import { Bell, ListChecks } from "lucide-react";
import { useState } from "react";
import { ComposerStrip } from "./composer-strip";
import { CountBadge } from "./count-badge";
import { NoticeCompactCard } from "./notice-compact-card";
import { TodayBriefList, useTodayTasks } from "./today-brief-list";
import { useUnreadTodayNotices } from "./today-notices";
import { Button } from "./ui/button";
import { useTodayOverview } from "./use-today-overview";

function NoticeDrawer({ notices, readOnly }: { notices: Notice[]; readOnly: boolean }) {
  const t = useText();
  const { refresh, error } = useInbox("all");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  async function markAll() {
    setBusy(true);
    setFailure("");
    await attempt(
      async () => {
        for (const { org, id } of notices) await call("inbox_mark", { org, id, read: true });
      },
      (e) =>
        setFailure(
          errorMessage(e, {
            en: "Could not mark all as read.",
            ko: "모두 읽음으로 표시하지 못했어요.",
          }),
        ),
    );
    await refresh();
    setBusy(false);
  }
  const message = failure || error;
  return (
    <>
      <section className="brief-section" aria-label={t("Notifications", "알림")}>
        <header>
          <h3>{t("Notifications", "알림")}</h3>
          <CountBadge count={notices.length} tone="warning" />
          {!readOnly && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={busy || !notices.length}
              onClick={() => void markAll()}
            >
              {t("Mark all read", "모두 읽음")}
            </Button>
          )}
        </header>
        <ErrorLine>{message}</ErrorLine>
        {!notices.length && !message && (
          <p className="muted">{t("No unread notifications.", "읽지 않은 알림이 없어요.")}</p>
        )}
      </section>
      {notices.length > 0 && (
        <div className="notice-compact-list rounded-[10px] border border-border bg-card">
          {notices.map((n) => (
            <NoticeCompactCard key={n.id} notice={n} readOnly={readOnly || busy} />
          ))}
        </div>
      )}
    </>
  );
}

type Props = {
  openThreads: OpenThreadItem[];
  suggestions: string[];
  pendingProposals?: PendingProposal[];
  sessionId?: string;
  refresh: () => void;
  overviewError?: string;
  readOnly?: boolean;
};

export function TodayBriefingPopover({
  openThreads,
  suggestions,
  pendingProposals,
  sessionId,
  refresh,
  overviewError,
  readOnly = false,
}: Props) {
  const t = useText();
  const notices = useUnreadTodayNotices();
  const { tasks, error } = useTodayTasks(openThreads);
  return (
    <ComposerStrip
      className="today-briefing-bar"
      items={[
        {
          name: t("Notifications", "알림"),
          triggerLabel: t("Open notifications", "알림 열기"),
          counts: [],
          badge: { count: notices.length, warning: true },
          icon: <Bell size={14} aria-hidden="true" />,
          panelClass: "today-briefing-popover",
          content: () => <NoticeDrawer notices={notices} readOnly={readOnly} />,
        },
        {
          name: t("To-do", "할 일"),
          triggerLabel: t("Open to-dos", "할 일 열기"),
          counts: [],
          badge: { count: tasks.length, warning: false },
          icon: <ListChecks size={14} aria-hidden="true" />,
          panelClass: "today-briefing-popover",
          content: (close) => (
            <TodayBriefList
              tasks={tasks}
              error={overviewError || error}
              suggestions={suggestions}
              pendingProposals={pendingProposals}
              sessionId={sessionId}
              readOnly={readOnly}
              refresh={refresh}
              close={close}
            />
          ),
        },
      ]}
    />
  );
}

export function RemoteTodayDrawers({
  readOnly,
  sessionId,
}: { readOnly: boolean; sessionId: string }) {
  const { overview, overviewError, refresh } = useTodayOverview(sessionId);
  return (
    <TodayBriefingPopover
      readOnly={readOnly}
      openThreads={overview?.openThreads ?? []}
      suggestions={overview?.suggestions ?? []}
      pendingProposals={overview?.pendingProposals}
      sessionId={sessionId}
      overviewError={overviewError}
      refresh={refresh}
    />
  );
}
