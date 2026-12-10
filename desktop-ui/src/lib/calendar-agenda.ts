import type { InboxState, Notice } from "./inbox-store";

export function seoulDay(value: string | Date = new Date()) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function calendarAgenda(state: InboxState, tag = "all", today = seoulDay()) {
  const sources = state.sources.filter(
    (s) => s.service === "google-calendar" && s.enabled && (tag === "all" || s.org === tag),
  );
  const current = new Set(
    sources
      .filter((s) => !s.error && (!s.lastChecked || seoulDay(s.lastChecked) === today))
      .map((s) => s.id),
  );
  const seen = new Set<string>();
  const events = state.items
    .filter((n) => {
      if (n.service !== "google-calendar" || !current.has(n.sourceId) || n.archived) return false;
      const key = n.url || n.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  return { events, sources, unavailable: sources.filter((s) => !current.has(s.id)) };
}

export function calendarTiming(notice: Notice) {
  return notice.body.split("\n")[0]?.split(" · ")[0] || "시간 확인 필요";
}
