import { ErrorLine } from "@/components/ui/error-line";
import type { Notice } from "@/lib/inbox-store";
import { BotNoticeChip } from "./bot-notice-chip";
import { NoticeActions } from "./notice-actions";
import { NoticeReply } from "./notice-reply";
import { NoticeAccount, NoticeService } from "./notice-service";
import { NoticeTodo } from "./notice-todo";
import { noticeServiceLabel, useNoticeCard } from "./today-notices";
import { StatusBadge } from "./ui/status-badge";

function noticeLocation(n: Notice, location: string | undefined, kind: string | undefined) {
  if (!location) return "";
  const prefix = n.service === "slack" && kind !== "dm" ? "#" : "";
  return `${prefix}${location.replace(/^#/, "")}`;
}

export function NoticeCompactCard({
  notice: n,
  readOnly = false,
}: { notice: Notice; readOnly?: boolean }) {
  const card = useNoticeCard(n);
  const { context, title, body, action, summaryState, badge, relation, time } = card;
  const calendar = n.service === "google-calendar";
  const location = noticeLocation(n, context?.location, context?.kind);
  return (
    <article
      className={`notice-chat-card is-compact${n.read ? " is-read" : ""}`}
      aria-label={`${noticeServiceLabel(n.service)} 알림`}
    >
      <header className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        <div className="notice-compact-meta flex min-w-0 flex-[1_1_14rem] items-center gap-1.5">
          <NoticeService service={n.service} label={noticeServiceLabel(n.service)} />
          {!calendar && (
            <strong className="min-w-0 truncate text-[13px] font-semibold text-foreground">
              {context?.sender || "보낸 사람 확인 안 됨"}
            </strong>
          )}
          {location && <span className="notice-location min-w-0 truncate">{location}</span>}
          <span aria-hidden="true">·</span>
          <time className="notice-chat-time shrink-0" dateTime={time.dateTime} title={time.title}>
            {time.label}
          </time>
          <NoticeAccount org={n.org} />
          {!calendar && <BotNoticeChip notice={n} />}
        </div>
        <NoticeActions
          notice={n}
          busy={card.busy}
          readOnly={readOnly}
          onMark={card.mark}
          onOpen={card.onOpen}
          extra={
            <>
              <NoticeReply notice={n} compact />
              <NoticeTodo notice={n} compact />
            </>
          }
        />
      </header>
      <p className="notice-compact-text m-0 line-clamp-2 text-[13px] leading-[19px] text-muted-foreground">
        {!calendar && <span className="notice-relation">{relation}</span>}
        {badge && (
          <StatusBadge tone={badge.tone}>
            {badge.label} {n.classification?.score}
          </StatusBadge>
        )}
        {n.classification?.learned && (
          <span className="notice-learned">{n.classification.learned}</span>
        )}
        {title && <strong>{title}</strong>}
        {body && <span className="notice-chat-body">{body}</span>}
      </p>
      {summaryState === "ready" && (
        <p className="notice-summary-action" title="AI 요약 · 원문 확인 가능">
          <strong>내가 할 일</strong>
          <span className="min-w-0 truncate">{action || "명시된 요청 없음"}</span>
          <small className="notice-summary-label">AI 요약</small>
        </p>
      )}
      <ErrorLine>{card.error}</ErrorLine>
    </article>
  );
}
