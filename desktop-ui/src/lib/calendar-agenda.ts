import type { Text } from "@/features/organizations/language";
import type { InboxState, Notice } from "./inbox-store";
import { inboxProfile } from "./notice-policy.ts";

import { localDateKey as localDay } from "./format.ts";
export { localDay };

export function calendarAgenda(state: InboxState, tag = "all", today = localDay()) {
  const sources = state.sources.filter(
    (s) =>
      inboxProfile(s.service).calendarSnapshot && s.enabled && (tag === "all" || s.org === tag),
  );
  const current = new Set(
    sources
      .filter((s) => !s.error && (!s.lastChecked || localDay(s.lastChecked) === today))
      .map((s) => s.id),
  );
  const seen = new Set<string>();
  const events = state.items
    .filter((n) => {
      if (!inboxProfile(n.service).calendarSnapshot || !current.has(n.sourceId) || n.archived)
        return false;
      const key = n.url || n.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  return { events, sources, unavailable: sources.filter((s) => !current.has(s.id)) };
}

export function calendarTiming(notice: Notice, t: Text) {
  return notice.body.split("\n")[0]?.split(" · ")[0] || t("Check the time", "시간 확인 필요");
}

export type CalendarTiming = { startAt: number; endAt?: number | null; allDay?: string | null };

export function formatCalendarTime(timing: CalendarTiming, fallback: string) {
  if (timing.allDay) return `All day · ${timing.allDay}`;
  if (timing.endAt == null && fallback.includes("–")) return fallback;
  if (fallback.startsWith("All day · ")) return fallback;
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const starts = time.format(new Date(timing.startAt * 1000));
  return timing.endAt == null ? starts : `${starts}–${time.format(new Date(timing.endAt * 1000))}`;
}
