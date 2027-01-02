import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import type { Notice } from "@/lib/inbox-store";
import { noticeService } from "@/lib/notice-services";
import { BotNoticeChip } from "./bot-notice-chip";
import { NoticeActions } from "./notice-actions";
import { NoticeReply } from "./notice-reply";
import { NoticeAccount, NoticeService } from "./notice-service";
import { NoticeTodo } from "./notice-todo";
import { noticeServiceLabel, useNoticeCard } from "./today-notices";
import { StatusBadge } from "./ui/status-badge";

function noticeLocation(n: Notice, location: string | undefined, kind: string | undefined) {
  if (!location) return "";
  const prefix = noticeService(n.service)?.channelMessages && kind !== "dm" ? "#" : "";
  return `${prefix}${location.replace(/^#/, "")}`;
}

export function NoticeCompactCard({
  notice: n,
  readOnly = false,
}: { notice: Notice; readOnly?: boolean }) {
  const t = useText();
  const card = useNoticeCard(n);
  const { context, title, body, action, summaryState, badge, relation, time } = card;
  const calendar = summaryState === "calendar";
  const location = noticeLocation(n, context?.location, context?.kind);
  return (
    <article
      className={`notice-chat-card is-compact m-0! rounded-none! border-0! bg-transparent! px-2.5! pt-[7px]! pb-2! shadow-none!${n.read ? " is-read" : ""}`}
      aria-label={t("{service} notification", "{service} 알림", {
        service: noticeServiceLabel(n.service, t),
      })}
    >
      <header className="mb-px! flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        <div className="notice-compact-meta flex min-w-0 flex-[1_1_14rem] items-center gap-1.5">
          <NoticeService service={n.service} label={noticeServiceLabel(n.service, t)} />
          {!calendar && (
            <strong className="min-w-0 truncate text-[13px] font-semibold text-foreground">
              {context?.sender || t("Sender unknown", "보낸 사람 확인 안 됨")}
            </strong>
          )}
          {location && (
            <span className="notice-location m-0! min-w-0 truncate text-xs!">{location}</span>
          )}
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
      <p className="notice-compact-text m-0 line-clamp-2 text-[13px] leading-[19px] text-muted-foreground [&>*]:mr-1.5! [&>*]:inline! [&>*]:whitespace-normal!">
        {!calendar && <span className="notice-relation">{relation}</span>}
        {badge && (
          <StatusBadge tone={badge.tone}>
            {badge.label} {n.classification?.score}
          </StatusBadge>
        )}
        {n.classification?.learned && (
          <span className="notice-learned">{n.classification.learned}</span>
        )}
        {title && <strong className="font-semibold! text-foreground!">{title}</strong>}
        {body && (
          <span className="notice-chat-body [font-size:inherit]! [line-height:inherit]!">
            {body}
          </span>
        )}
      </p>
      {summaryState === "ready" && (
        <p
          className="notice-summary-action mx-0! mt-px! mb-0! flex! flex-row! items-baseline! gap-1.5! text-xs! leading-[18px]!"
          title={t("AI summary · Original available", "AI 요약 · 원문 확인 가능")}
        >
          <strong>{t("Your to-do", "내가 할 일")}</strong>
          <span className="min-w-0 truncate">
            {action || t("No explicit request", "명시된 요청 없음")}
          </span>
          <small className="notice-summary-label">{t("AI summary", "AI 요약")}</small>
        </p>
      )}
      <ErrorLine>{card.error}</ErrorLine>
    </article>
  );
}
