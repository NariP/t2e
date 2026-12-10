import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useDirectory } from "../organizations/store";
type Summary = { bucket: string; count: number };
async function unread(orgs: string[]) {
  const summaries = await Promise.all(
    orgs.map(async (organization) => {
      const rows = await invoke<Summary[]>("inbox_action", {
        request: { kind: "summary", organization },
      });
      return [...new Map(rows.map((row) => [row.bucket, row.count])).values()].reduce(
        (a, b) => a + b,
        0,
      );
    }),
  );
  const agenda = await invoke<{ events: { read?: boolean }[] }>("inbox_action", {
    request: { kind: "calendarAgenda", organizations: orgs },
  });
  return summaries.reduce((a, b) => a + b, 0) + agenda.events.filter((e) => !e.read).length;
}
export function ImportantNoticeBadge({ ko }: { ko: boolean }) {
  const { directory } = useDirectory();
  const scope = JSON.stringify(
    directory?.organizations
      .filter((o) => !directory.current || o.id === directory.current)
      .map((o) => o.id) ?? [],
  );
  const [seen, setSeen] = useState({ scope: "", count: 0, error: false });
  useEffect(() => {
    const orgs = JSON.parse(scope) as string[];
    if (!orgs.length) return;
    let seq = 0;
    const refresh = () => {
      seq += 1;
      const ticket = seq;
      void unread(orgs).then(
        (count) => {
          if (ticket === seq) setSeen({ scope, count, error: false });
        },
        () => {
          if (ticket === seq) setSeen((last) => ({ ...last, error: true }));
        },
      );
    };
    const changed = (e: Event) => {
      if (orgs.includes((e as CustomEvent).detail)) refresh();
    };
    refresh();
    window.addEventListener("t2e:notice-change", changed);
    window.addEventListener("focus", refresh);
    return () => {
      seq += 1;
      window.removeEventListener("t2e:notice-change", changed);
      window.removeEventListener("focus", refresh);
    };
  }, [scope]);
  const count = scope === seen.scope ? seen.count : 0;
  const label = ko ? `읽지 않은 오늘 알림 ${count}개` : `${count} unread Today notifications`;
  return count > 0 ? (
    <b
      className="important-notice-badge"
      aria-label={label + (seen.error ? (ko ? " · 갱신 확인 필요" : " · refresh pending") : "")}
      title={label}
    >
      {count > 99 ? "99+" : count}
    </b>
  ) : null;
}
