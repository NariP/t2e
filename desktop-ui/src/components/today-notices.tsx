import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import { type Notice, isTodayUnread, useInbox } from "@/lib/inbox-store";
import { type NoticeGroup, groupNotices, noticeCardDisplay } from "@/lib/notice-display";
import { type TalkBucket, talkBucket } from "@/lib/notice-policy";
import { useAction } from "@/lib/use-action";
import { useNow } from "@/lib/use-now";
import { call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useMemo, useState } from "react";
import { BotNoticeChip } from "./bot-notice-chip";
import { CountBadge } from "./count-badge";
import { NoticeActions } from "./notice-actions";
import { NoticeReply } from "./notice-reply";
import { NoticeAccount, NoticeService } from "./notice-service";
import { NoticeTodo } from "./notice-todo";
import { Button } from "./ui/button";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import "./today-notices.css";
import { calendarAgenda } from "@/lib/calendar-agenda";

const services: Record<string, string> = {
  slack: "Slack",
  gmail: "Gmail",
  notion: "Notion",
  figma: "Figma",
  "google-calendar": "캘린더",
};
export function ImportantNoticeBadge() {
  const t = useText();
  const { error } = useInbox("all");
  const count = useUnreadTodayNotices().length;
  const title = t("{count} unread notifications today", "읽지 않은 오늘 알림 {count}개", { count });
  const label = error
    ? t(
        "{count} unread notifications today · Refresh needs attention",
        "읽지 않은 오늘 알림 {count}개 · 갱신 확인 필요",
        { count },
      )
    : title;
  return (
    <CountBadge
      count={count}
      tone="warning"
      className="important-notice-badge"
      aria-label={label}
      title={title}
    />
  );
}
export function useTodayNotices() {
  const { state } = useInbox("all");
  return useMemo(
    () =>
      [
        ...state.items.filter(
          (n) => n.service !== "google-calendar" && isTodayUnread(n, state.sources),
        ),
        ...calendarAgenda(state).events,
      ].sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
    [state],
  );
}
export function useUnreadTodayNotices() {
  const notices = useTodayNotices();
  return useMemo(() => notices.filter((notice) => !notice.read), [notices]);
}
export function noticeAge(timestamp: string, now = Date.now()) {
  const elapsed = Math.floor((now - Date.parse(timestamp)) / 1000);
  if (!Number.isFinite(elapsed)) return "시간 확인 안 됨";
  if (elapsed < 0) return "예정";
  if (elapsed < 60) return "방금";
  if (elapsed < 3600) return `${Math.floor(elapsed / 60)}분 전`;
  if (elapsed < 86400) return `${Math.floor(elapsed / 3600)}시간 전`;
  return `${Math.floor(elapsed / 86400)}일 전`;
}
const talkBadges: Record<Exclude<TalkBucket, "low">, { tone: StatusTone; label: string }> = {
  reply_important: { tone: "warning", label: "답 필요 · 중요" },
  reply: { tone: "info", label: "답 필요" },
  fyi: { tone: "neutral", label: "알아 둘 것" },
};

function getRelation(n: Notice, context: Notice["context"]) {
  if (context?.mentionedYou) return "나를 멘션";
  switch (context?.kind) {
    case "dm":
      return "다이렉트 메시지";
    case "thread":
      return "내 스레드 답글";
    case "channel":
      return "내 채널 논의";
    case "name":
      return "이름 부름";
    case "comment":
      return "새 댓글";
    case "mail": {
      if (n.classification?.label === "service_impact") return "운영 영향";
      const isImportant =
        n.classification?.label === "important" || (!n.classification && n.important);
      return isImportant ? "중요 메일" : "새 메일";
    }
    default:
      return n.service === "google-calendar" ? "일정" : "새 알림";
  }
}

export function noticeServiceLabel(service: string) {
  return services[service] || service;
}

export function useNoticeCard(n: Notice) {
  const t = useText();
  const { refresh } = useInbox("all");
  const { busy, error, run: execute, setError } = useAction("");
  const now = useNow(60000);
  const display = noticeCardDisplay(n, t);
  const bucket = talkBucket(n);
  const badge = bucket && bucket !== "low" ? talkBadges[bucket] : undefined;
  async function mark(change: { read?: boolean; archived?: boolean }) {
    await execute(
      async () => {
        await call("inbox_mark", { org: n.org, id: n.id, ...change });
        await refresh();
      },
      (e) => errorMessage(e, "알림을 처리하지 못했어요."),
    );
  }
  async function open() {
    await attempt(
      async () => {
        await call("inbox_open", { org: n.org, id: n.id });
      },
      (e) => {
        setError(errorMessage(e, "알림을 처리하지 못했어요."));
      },
    );
  }
  const parsedTimestamp = n.timestamp ? Date.parse(n.timestamp) : Number.NaN;
  const validTime = Number.isFinite(parsedTimestamp);
  return {
    ...display,
    busy,
    error,
    badge,
    relation: getRelation(n, display.context),
    time: {
      dateTime: validTime ? n.timestamp : undefined,
      title: validTime ? formatDateTime(parsedTimestamp) : undefined,
      label: noticeAge(n.timestamp, now),
    },
    mark: (change: { read?: boolean; archived?: boolean }) => void mark(change),
    onOpen: (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (nativeWorkspace && !remoteWorkspace) {
        e.preventDefault();
        void open();
      }
    },
  };
}

export function NoticeChatCard({
  notice: n,
  readOnly = false,
  grouped = false,
  showOriginalLabel = false,
}: { notice: Notice; readOnly?: boolean; grouped?: boolean; showOriginalLabel?: boolean }) {
  const {
    context,
    title,
    body,
    action,
    summaryState,
    busy,
    error,
    badge,
    relation,
    time,
    mark,
    onOpen,
  } = useNoticeCard(n);
  return (
    <article
      className={`notice-chat-card${grouped ? " is-grouped" : ""}${n.read ? " is-read" : ""}`}
      aria-label={`${noticeServiceLabel(n.service)} 알림`}
    >
      <header>
        <div className="notice-source-meta">
          {!grouped && <NoticeService service={n.service} label={noticeServiceLabel(n.service)} />}
          <NoticeAccount org={n.org} />
          {n.service !== "google-calendar" && <BotNoticeChip notice={n} />}
        </div>
        <time className="notice-chat-time" dateTime={time.dateTime} title={time.title}>
          {time.label}
        </time>
        <NoticeActions
          notice={n}
          showOriginalLabel={showOriginalLabel}
          busy={busy}
          readOnly={readOnly}
          onMark={mark}
          onOpen={onOpen}
        />
      </header>
      {n.service !== "google-calendar" && (
        <div className="notice-chat-context">
          <strong>{context?.sender || "보낸 사람 확인 안 됨"}</strong>
          <span className="notice-relation">{relation}</span>
          {badge && (
            <StatusBadge tone={badge.tone}>
              {badge.label} {n.classification?.score}
            </StatusBadge>
          )}
          {n.classification?.learned && (
            <span className="notice-learned">{n.classification.learned}</span>
          )}
        </div>
      )}
      {context?.location && (
        <p className="notice-location">
          {n.service === "slack" && context.kind !== "dm" ? "#" : ""}
          {context.location.replace(/^#/, "")}
        </p>
      )}
      {title && <h3>{title}</h3>}
      {body && <p className="notice-chat-body muted">{body}</p>}
      {summaryState === "ready" && (
        <>
          <p className="notice-summary-action">
            <strong>내가 할 일</strong>
            <span>{action || "명시된 요청 없음"}</span>
          </p>
          <small className="notice-summary-label">AI 요약 · 원문 확인 가능</small>
        </>
      )}
      {!readOnly && (
        <footer>
          <NoticeTodo notice={n} />
          <NoticeReply notice={n} />
        </footer>
      )}
      <ErrorLine>{error}</ErrorLine>
    </article>
  );
}

function getVisibleNotices(
  notices: NoticeGroup["notices"],
  expanded: boolean,
  chronological: boolean,
) {
  if (expanded) return notices;
  return chronological ? notices.slice(-5) : notices.slice(0, 5);
}

export function NoticePlatformGroup({
  group,
  readOnly = false,
  chronological = false,
  showOriginalLabel = false,
}: {
  group: NoticeGroup;
  readOnly?: boolean;
  chronological?: boolean;
  showOriginalLabel?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const rows = getVisibleNotices(group.notices, expanded, chronological);
  return (
    <section
      className="notice-platform-group"
      aria-label={`${services[group.service] || group.service} 알림 묶음`}
    >
      <div className="notice-platform-heading">
        <NoticeService service={group.service} label={services[group.service] || group.service} />
        {["slack", "notion", "figma"].includes(group.service) && (
          <strong>{services[group.service]}</strong>
        )}
        <span>{group.notices.length}개</span>
      </div>
      {rows.map((n) => (
        <NoticeChatCard
          key={n.id}
          notice={n}
          readOnly={readOnly}
          grouped
          showOriginalLabel={showOriginalLabel}
        />
      ))}
      {group.notices.length > 5 && (
        <Button
          variant="outline"
          className="notice-group-more"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "접기" : `${group.notices.length - 5}개 더 보기`}
        </Button>
      )}
    </section>
  );
}
export function NoticeGroups({
  notices,
  readOnly = false,
  showOriginalLabel = false,
}: { notices: Notice[]; readOnly?: boolean; showOriginalLabel?: boolean }) {
  return (
    <>
      {groupNotices(notices).map((group) => (
        <NoticePlatformGroup
          key={group.service}
          group={group}
          readOnly={readOnly}
          showOriginalLabel={showOriginalLabel}
        />
      ))}
    </>
  );
}
