import type { Text } from "@/features/organizations/language";
import { displayLanguage } from "./error-text.ts";
import type { Notice } from "./inbox-store";
import { talkRank } from "./notice-policy.ts";
import { noticeService } from "./notice-services.ts";
import { currentText } from "./translation.ts";

const internalId = /\b[UWDCGB][A-Z0-9]{8,}\b/g;
const readable = (value: string) =>
  value
    .replace(internalId, "")
    .replace(/\s*·\s*$/, "")
    .trim();

function messageTitle(service: string, title: string, sender?: string) {
  if (!/\b[UWDCGB][A-Z0-9]{8,}\b/.test(title)) return title;
  const t = currentText();
  return sender
    ? t("Message from {sender}", "{sender} 메시지", { sender })
    : t("New {service} message", "{service} 새 메시지", { service });
}

function messageContext(context: Notice["context"]) {
  if (!context) return undefined;
  return {
    ...context,
    sender: readable(context.sender),
    location: context.kind === "dm" ? "" : readable(context.location),
  };
}

export function noticeDisplay(notice: Notice) {
  const t = currentText();
  const service = noticeService(notice.service);
  if (!service?.channelMessages)
    return { title: notice.title, body: notice.body, context: notice.context };
  const context = messageContext(notice.context);
  const title = messageTitle(service.names[displayLanguage()], notice.title, context?.sender);
  const body = notice.body
    .replace(/<@[UW][A-Z0-9]{8,}(?:\|([^>]+))?>/g, (_match, name: string | undefined) =>
      name ? ` @${name} ` : "",
    )
    .replace(/<#[CGB][A-Z0-9]{8,}(?:\|([^>]+))?>/g, (_match, name: string | undefined) =>
      name ? `#${name}` : t("Channel", "대화방"),
    );
  return {
    title,
    body:
      body.trim() ||
      t(
        "Open the original message to read the content that couldn't be loaded.",
        "메시지 내용을 가져오지 못했어요. 원문 보기에서 확인해 주세요.",
      ),
    context,
  };
}

export function noticeCardDisplay(notice: Notice, t: Text) {
  const display = noticeDisplay(notice);
  if (noticeService(notice.service)?.calendar)
    return { ...display, action: null, summaryState: "calendar" as const };
  if (notice.classification && ["promotion", "spam"].includes(notice.classification.label))
    return {
      ...display,
      title: "",
      body: t("Ads and spam aren't summarized automatically.", "광고·스팸은 자동 요약하지 않아요."),
      action: null,
      summaryState: "skipped" as const,
    };
  if (notice.archived && !notice.summary)
    return {
      ...display,
      title: "",
      body: t(
        "Check archived notifications in the original.",
        "보관한 알림은 원문에서 확인해 주세요.",
      ),
      action: null,
      summaryState: "skipped" as const,
    };
  if (!notice.summary) return { ...display, action: null, summaryState: "source" as const };
  if (notice.summary.status === "ready")
    return {
      ...display,
      title: notice.summary.request,
      body: notice.summary.evidence
        ? t("Basis · {evidence}", "근거 · {evidence}", { evidence: notice.summary.evidence })
        : "",
      action: notice.summary.action,
      summaryState: "ready" as const,
    };
  return {
    ...display,
    title: "",
    body:
      notice.summary.status === "failed"
        ? t(
            "Couldn't load the AI summary. Check the original.",
            "AI 요약을 불러오지 못했어요. 원문에서 확인해 주세요.",
          )
        : t("Preparing the AI summary…", "AI 요약을 준비하고 있어요."),
    action: null,
    summaryState: notice.summary.status === "failed" ? ("failed" as const) : ("pending" as const),
  };
}

export type NoticeGroup = { service: string; notices: Notice[] };
export function groupNotices(notices: Notice[]): NoticeGroup[] {
  const groups = new Map<string, Notice[]>();
  const seen = new Set<string>();
  for (const notice of [...notices].sort(
    (a, b) => talkRank(a) - talkRank(b) || b.timestamp.localeCompare(a.timestamp),
  )) {
    if (seen.has(notice.id)) continue;
    seen.add(notice.id);
    const group = groups.get(notice.service) || [];
    group.push(notice);
    groups.set(notice.service, group);
  }
  return [...groups].map(([service, notices]) => ({ service, notices }));
}
