import { z } from "zod";
import type { InboxNotice } from "./ipc.generated";
import { noticeService } from "./notice-services.ts";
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
      kind: noticeService(service)?.displayKind ?? service,
      mentionedYou: null,
    },
  };
}

export function noticeLink(service: string, raw: string | null) {
  if (!raw) return noticeService(service)?.homeUrl;
  if (!/^https?:\/\//iu.test(raw) || !URL.canParse(raw)) return undefined;
  const url = new URL(raw);
  if (url.username || url.password) return undefined;
  return url.href;
}
