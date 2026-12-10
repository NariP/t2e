import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import type { Language } from "../onboarding/model";
import type { Directory } from "../organizations/policy";

type Schedule = {
  events: { id: number; title: string; place: string; when: string }[];
  unavailable: string[];
};
export function CalendarAgenda({
  directory,
  language,
}: { directory: Directory; language: Language }) {
  const [value, show] = useState<Schedule | null>(null);
  const [error, fail] = useState("");
  const organizations = useMemo(
    () =>
      directory.organizations
        .filter((org) => !directory.current || org.id === directory.current)
        .map((org) => org.id),
    [directory.current, directory.organizations],
  );
  useEffect(() => {
    const sequence = { value: 0 };
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      const ticket = ++sequence.value;
      void invoke<Schedule>("inbox_action", {
        request: { kind: "calendarAgenda", organizations },
      }).then(
        (result) => {
          if (live && ticket === sequence.value) {
            show(result);
            fail("");
          }
        },
        (err) => {
          if (live && ticket === sequence.value) {
            show(null);
            fail(String(err));
          }
        },
      );
    }
    function schedule() {
      const tomorrow = new Date();
      tomorrow.setHours(24, 0, 0, 0);
      timer = setTimeout(
        () => {
          refresh();
          schedule();
        },
        Math.max(1, tomorrow.getTime() - Date.now()),
      );
    }
    function changed(event: Event) {
      if (organizations.includes((event as CustomEvent).detail)) refresh();
    }
    show(null);
    fail("");
    refresh();
    schedule();
    window.addEventListener("focus", refresh);
    window.addEventListener("t2e:notice-change", changed);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("t2e:notice-change", changed);
    };
  }, [organizations]);
  if (error) return <p role="alert">{error}</p>;
  if (!value?.events?.length && !value?.unavailable?.length) return null;
  const ko = language === "ko";
  const title = ko ? "오늘 일정" : "Today’s calendar";
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      {value.events.length > 0 && (
        <ul>
          {value.events.map((e) => (
            <li key={e.id}>
              <strong>{e.title}</strong> · {ko ? e.when.replace(/^All day/u, "종일") : e.when} ·{" "}
              {e.place}
            </li>
          ))}
        </ul>
      )}
      {value.unavailable.length > 0 && (
        <p>
          {ko ? "오늘 일정을 동기화해야 하는 캘린더" : "Calendars awaiting today’s sync"} ·{" "}
          {value.unavailable.join(", ")}
        </p>
      )}
    </section>
  );
}
