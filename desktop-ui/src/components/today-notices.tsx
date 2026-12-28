import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { displayLanguage } from "@/lib/error-text";
import { errorMessage } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import { type Notice, isTodayUnread, useInbox } from "@/lib/inbox-store";
import { type NoticeGroup, groupNotices, noticeCardDisplay } from "@/lib/notice-display";
import { type TalkBucket, inboxProfile, talkBucket } from "@/lib/notice-policy";
import { noticeService } from "@/lib/notice-services";
import { currentText } from "@/lib/translation";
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
          (n) => !inboxProfile(n.service).calendarSnapshot && isTodayUnread(n, state.sources),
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
export function noticeAge(timestamp: string, now = Date.now(), t: Text = currentText()) {
  const elapsed = Math.floor((now - Date.parse(timestamp)) / 1000);
  if (!Number.isFinite(elapsed)) return t("Time unknown", "시간 확인 안 됨");
  if (elapsed < 0) return t("Scheduled", "예정");
  if (elapsed < 60) return t("Just now", "방금");
  if (elapsed < 3600)
    return t("{count} min ago", "{count}분 전", { count: Math.floor(elapsed / 60) });
  if (elapsed < 86400)
    return t("{count} hr ago", "{count}시간 전", { count: Math.floor(elapsed / 3600) });
  const days = Math.floor(elapsed / 86400);
  return days === 1
    ? t("1 day ago", "1일 전")
    : t("{count} days ago", "{count}일 전", { count: days });
}
const talkBadges = (
  t: Text,
): Record<Exclude<TalkBucket, "low">, { tone: StatusTone; label: string }> => ({
  reply_important: { tone: "warning", label: t("Needs reply · Important", "답 필요 · 중요") },
  reply: { tone: "info", label: t("Needs reply", "답 필요") },
  fyi: { tone: "neutral", label: t("Good to know", "알아 둘 것") },
});

function mailRelation(t: Text, n: Notice) {
  if (n.classification?.label === "service_impact") return t("Affects operations", "운영 영향");
  const isImportant = n.classification?.label === "important" || (!n.classification && n.important);
  return isImportant ? t("Important mail", "중요 메일") : t("New mail", "새 메일");
}

function getRelation(t: Text, n: Notice, context: Notice["context"]) {
  if (context?.mentionedYou) return t("Mentioned you", "나를 멘션");
  switch (context?.kind) {
    case "dm":
      return t("Direct message", "다이렉트 메시지");
    case "thread":
      return t("Reply in your thread", "내 스레드 답글");
    case "channel":
      return t("Discussion in your channel", "내 채널 논의");
    case "name":
      return t("Called your name", "이름 부름");
    case "comment":
      return t("New comment", "새 댓글");
    case "mail":
      return mailRelation(t, n);
    default:
      return inboxProfile(n.service).calendarSnapshot
        ? t("Event", "일정")
        : t("New notification", "새 알림");
  }
}

export function noticeServiceLabel(service: string, t: Text = currentText()) {
  if (inboxProfile(service).calendarSnapshot) return t("Calendar", "캘린더");
  return noticeService(service)?.names[displayLanguage()] ?? service;
}

export function useNoticeCard(n: Notice) {
  const t = useText();
  const { refresh } = useInbox("all");
  const { busy, error, run: execute, setError } = useAction("");
  const now = useNow(60000);
  const display = noticeCardDisplay(n, t);
  const handleFailed = {
    en: "Could not handle the notification.",
    ko: "알림을 처리하지 못했어요.",
  };
  const bucket = talkBucket(n);
  const badge = bucket && bucket !== "low" ? talkBadges(t)[bucket] : undefined;
  async function mark(change: { read?: boolean; archived?: boolean }) {
    await execute(
      async () => {
        await call("inbox_mark", { org: n.org, id: n.id, ...change });
        await refresh();
      },
      (e) => errorMessage(e, handleFailed),
    );
  }
  async function open() {
    await attempt(
      async () => {
        await call("inbox_open", { org: n.org, id: n.id });
      },
      (e) => {
        setError(errorMessage(e, handleFailed));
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
    relation: getRelation(t, n, display.context),
    time: {
      dateTime: validTime ? n.timestamp : undefined,
      title: validTime ? formatDateTime(parsedTimestamp) : undefined,
      label: noticeAge(n.timestamp, now, t),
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
  const t = useText();
  const serviceLabel = noticeServiceLabel(n.service, t);
  return (
    <article
      className={`notice-chat-card${grouped ? " is-grouped" : ""}${n.read ? " is-read" : ""}`}
      aria-label={t("{service} notification", "{service} 알림", { service: serviceLabel })}
    >
      <header>
        <div className="notice-source-meta">
          {!grouped && <NoticeService service={n.service} label={serviceLabel} />}
          <NoticeAccount org={n.org} />
          {!inboxProfile(n.service).calendarSnapshot && <BotNoticeChip notice={n} />}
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
      {!inboxProfile(n.service).calendarSnapshot && (
        <div className="notice-chat-context">
          <strong>{context?.sender || t("Sender unknown", "보낸 사람 확인 안 됨")}</strong>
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
          {noticeService(n.service)?.channelMessages && context.kind !== "dm" ? "#" : ""}
          {context.location.replace(/^#/, "")}
        </p>
      )}
      {title && <h3>{title}</h3>}
      {body && <p className="notice-chat-body muted">{body}</p>}
      {summaryState === "ready" && (
        <>
          <p className="notice-summary-action">
            <strong>{t("Your to-do", "내가 할 일")}</strong>
            <span>{action || t("No explicit request", "명시된 요청 없음")}</span>
          </p>
          <small className="notice-summary-label">
            {t("AI summary · Original available", "AI 요약 · 원문 확인 가능")}
          </small>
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

function noticeCount(t: Text, count: number) {
  return count === 1
    ? t("1 notification", "1개")
    : t("{count} notifications", "{count}개", { count });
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
  const t = useText();
  const serviceLabel = noticeServiceLabel(group.service, t);
  const [expanded, setExpanded] = useState(false);
  const rows = getVisibleNotices(group.notices, expanded, chronological);
  const hidden = group.notices.length - 5;
  return (
    <section
      className="notice-platform-group"
      aria-label={t("{service} notification group", "{service} 알림 묶음", {
        service: serviceLabel,
      })}
    >
      <div className="notice-platform-heading">
        <NoticeService service={group.service} label={serviceLabel} />
        {noticeService(group.service)?.brandIcon && <strong>{serviceLabel}</strong>}
        <span>{noticeCount(t, group.notices.length)}</span>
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
          {expanded
            ? t("Collapse", "접기")
            : t("Show {count} more", "{count}개 더 보기", { count: hidden })}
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
