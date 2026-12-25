import { useText } from "@/features/organizations/language";
import { calendarAgenda, calendarTiming, localDay } from "@/lib/calendar-agenda";
import { useInbox } from "@/lib/inbox-store";
import { tagLabel } from "@/lib/orgs";
import { CalendarDays, CalendarOff, ExternalLink } from "lucide-react";
import { ChatLink } from "./chat-link";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

export function JournalCalendar({
  tag,
  range,
}: { tag: string; range: { start: string; end: string } }) {
  const t = useText();
  const { state, error } = useInbox("all");
  const today = localDay();
  const { events, sources, unavailable } = calendarAgenda(state, tag, today);
  if (!sources.length) return null;
  const includesToday = range.start <= today && today <= range.end;
  return (
    <section
      className="journal-calendar"
      aria-label={t("Linked calendar events", "연결된 캘린더 일정")}
    >
      <h3>
        <CalendarDays size={16} />
        {t("Today's events", "오늘 일정")} <span>{includesToday ? events.length : 0}</span>
        {!!unavailable.length && (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t(
                  "Calendar connection status ({count})",
                  "캘린더 연결 상태 {count}개",
                  {
                    count: unavailable.length,
                  },
                )}
                title={t("Calendar connection status", "캘린더 연결 상태")}
              >
                <CalendarOff />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              className="calendar-status-popover"
              align="end"
              sideOffset={8}
              collisionPadding={12}
              aria-label={t("Calendar connection status", "캘린더 연결 상태")}
            >
              <strong>{t("Calendar connection status", "캘린더 연결 상태")}</strong>
              {unavailable.map((s) => (
                <div key={s.id}>
                  <span>{s.label}</span>
                  <small>
                    {s.error
                      ? t("Check the calendar connection", "캘린더 연결 확인 필요")
                      : t("Waiting to collect today's events", "오늘 일정 수집 대기")}
                  </small>
                </div>
              ))}
            </PopoverContent>
          </Popover>
        )}
      </h3>
      {error && (
        <output>{t("Could not check for event updates.", "일정 갱신을 확인하지 못했어요.")}</output>
      )}
      {!includesToday ? (
        <p className="journal-empty">
          {t(
            "The chosen period doesn't include today. Calendar events for other dates aren't shown yet.",
            "선택한 기간에는 오늘이 포함되지 않아요. 다른 날짜의 캘린더 일정은 아직 표시하지 않아요.",
          )}
        </p>
      ) : (
        <>
          <div className="journal-calendar-list">
            {events.map((n) => (
              <article key={n.id} className="journal-entry">
                <div className="journal-entry-meta">
                  <span className="journal-tag">{tagLabel(n.org)}</span>
                  <time dateTime={n.timestamp}>{calendarTiming(n, t)}</time>
                  {n.url && (
                    <ChatLink org={n.org} href={n.url}>
                      <span
                        aria-label={t("Open in calendar", "캘린더에서 열기")}
                        title={t("Open in calendar", "캘린더에서 열기")}
                      >
                        <ExternalLink size={14} />
                      </span>
                    </ChatLink>
                  )}
                </div>
                <strong>{n.title}</strong>
              </article>
            ))}
          </div>
          {!events.length && !unavailable.length && (
            <p className="journal-empty">
              {t("No events scheduled for today.", "오늘 예정된 일정이 없어요.")}
            </p>
          )}
        </>
      )}
    </section>
  );
}
