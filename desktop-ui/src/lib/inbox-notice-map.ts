import type { Notice } from "./inbox-store";
export type InboxNoticeRow = {
  classification?: Notice["classification"] | null;
  summary?: Notice["summary"] | null;
  bucket: string;
  score: number;
  sender: string;
  place: string;
};

export function mapInboxNoticeMeta(service: string, row: InboxNoticeRow) {
  const important = row.bucket === "reply" || row.bucket === "important";
  const label = important ? "important" : row.bucket;
  return {
    important,
    reason: row.bucket,
    summary: row.summary ?? undefined,
    classification: row.classification ?? {
      label,
      rule: true as const,
      score: row.score,
      confidence: 1,
    },
    context: {
      sender: row.sender,
      location: row.place,
      kind: service === "gmail" ? "mail" : service,
      mentionedYou: null,
    },
  };
}

const serviceHomes = new Map([
  ["slack", "https://app.slack.com/"],
  ["gmail", "https://mail.google.com/"],
  ["notion", "https://www.notion.so/"],
  ["figma", "https://www.figma.com/files/"],
  ["telegram", "https://web.telegram.org/"],
  ["calendar", "https://calendar.google.com/"],
  ["google-calendar", "https://calendar.google.com/"],
]);

export function noticeLink(service: string, raw: string | null) {
  if (!raw) return serviceHomes.get(service);
  if (!/^https?:\/\//iu.test(raw) || !URL.canParse(raw)) return undefined;
  const url = new URL(raw);
  if (url.username || url.password) return undefined;
  return url.href;
}
