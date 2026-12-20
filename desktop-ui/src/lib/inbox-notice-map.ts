import { z } from "zod";
import type { InboxNotice } from "./ipc.generated";
const summaryView = z.object({
  status: z.enum(["ready", "failed"]),
  request: z.string(),
  action: z.string().nullable(),
  evidence: z.string().optional(),
  model: z.string(),
  updatedAt: z.string(),
});

export function mapInboxNoticeMeta(service: string, row: InboxNotice) {
  const important = row.bucket === "reply" || row.bucket === "important";
  const label = important ? "important" : (row.bucket ?? "");
  const summary = summaryView.safeParse(row.summary);
  return {
    important,
    reason: row.bucket ?? "",
    summary: summary.data,
    classification: row.classification
      ? {
          ...row.classification,
          label: row.classification.label ?? "",
          learned: row.classification.learned ?? undefined,
        }
      : {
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
