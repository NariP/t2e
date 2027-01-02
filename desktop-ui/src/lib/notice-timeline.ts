import type { Notice } from "./inbox-store";
import { rowKey } from "./live-reply.ts";
import type { NoticeGroup } from "./notice-display";
import type { Session } from "./workspace";

type Message = Session["messages"][number];
export type NoticeAnchors = Record<string, { after: string; batch: number }>;
export type TranscriptRow =
  | { key: string; group: NoticeGroup }
  | { key: string; message: Message; index: number };

export function readNoticeAnchors(raw: unknown): NoticeAnchors {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter(
      ([, v]) =>
        v &&
        typeof v === "object" &&
        typeof v.after === "string" &&
        Number.isSafeInteger(v.batch) &&
        v.batch > 0,
    ),
  );
}

const HANDED_NOTIFICATION_MARKER = "[Assigned notification]";
const KOREAN_HANDED_NOTIFICATION_MARKER = "[맡긴 알림]";
const LEGACY_KOREAN_NOTICE_ID_LINE = /알림 ID:\s*(\S+)/g;

export const isHandedNotification = (text: string) =>
  text.startsWith(HANDED_NOTIFICATION_MARKER) || text.startsWith(KOREAN_HANDED_NOTIFICATION_MARKER);

export function handedNoticeIds(message: Message): string[] {
  if (!message.text.startsWith(KOREAN_HANDED_NOTIFICATION_MARKER)) return [];
  return [...message.text.matchAll(LEGACY_KOREAN_NOTICE_ID_LINE)].flatMap((m) =>
    m[1] ? [m[1]] : [],
  );
}
export function noticeTimeline(
  messages: Message[],
  notices: Notice[],
  stored: NoticeAnchors,
  lookup?: Map<string, Notice>,
) {
  let anchors = stored;
  const latest = messages.at(-1)?.id || "";
  let batch = 0;
  const seen = new Set<string>();
  const arrivals = [...notices]
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    .filter((n) => {
      if (seen.has(n.id)) return false;
      seen.add(n.id);
      return true;
    });
  for (const n of arrivals)
    if (!Object.hasOwn(anchors, n.id)) {
      if (anchors === stored) {
        anchors = Object.assign(Object.create(null), stored);
        batch = Math.max(0, ...Object.values(anchors).map((a) => a.batch)) + 1;
      }
      anchors[n.id] = { after: latest, batch };
    }
  const groups = new Map<string, { after: string; batch: number; group: NoticeGroup }>();
  const ids = new Set(messages.map((m) => m.id));
  for (const n of arrivals) {
    const a = anchors[n.id];
    if (!a) continue;
    const key = `notice:${a.batch}:${n.service}`;
    const after = a.after === "" || ids.has(a.after) ? a.after : latest;
    const entry = groups.get(key) || {
      after,
      batch: a.batch,
      group: { service: n.service, notices: [] },
    };
    entry.group.notices.push(n);
    groups.set(key, entry);
  }
  const byMessage = new Map<string, TranscriptRow[]>();
  for (const [key, g] of [...groups].sort((a, b) => a[1].batch - b[1].batch)) {
    byMessage.set(g.after, [...(byMessage.get(g.after) || []), { key, group: g.group }]);
  }
  const rows: TranscriptRow[] = [...(byMessage.get("") || [])];
  const cards = (key: string, ids: string[]) => {
    const byService = new Map<string, Notice[]>();
    for (const id of ids) {
      const n = lookup?.get(id);
      if (n) byService.set(n.service, [...(byService.get(n.service) || []), n]);
    }
    for (const [service, list] of byService)
      rows.push({ key: `${key}:${service}`, group: { service, notices: list } });
  };
  messages.forEach((message, index) => {
    if (!message.internal) {
      cards(`alert:${message.id}`, message.notices || []);
      rows.push({ key: rowKey(message), message, index });
    } else cards(`handed:${message.id}`, handedNoticeIds(message));
    rows.push(...(byMessage.get(message.id) || []));
  });
  if (anchors === stored && Object.keys(stored).length <= 5000) return { rows, anchors: stored };
  const retained = Object.entries(anchors)
    .sort((a, b) => b[1].batch - a[1].batch)
    .slice(0, 5000);
  return { rows, anchors: Object.fromEntries(retained) };
}
