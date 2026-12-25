import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { formatCalendarTime } from "./calendar-agenda";
import { visibleOrganizations } from "./host-workspace";
import { mapInboxNoticeMeta } from "./inbox-notice-map";
import type { InboxState, Notice, NotificationSource } from "./inbox-store";
import type { CalendarAgenda, InboxNotice, InboxSourceRow } from "./ipc.generated";
import { currentText } from "./translation.ts";

const sourceIdentity = z.object({
  name: z.string(),
  service: z.string(),
  account: z.string().nullish(),
  target: z.string().nullish(),
});

type InboxReads = {
  calendarAgenda: CalendarAgenda;
  sources: InboxSourceRow[];
  list: InboxNotice[];
};
function parseLastChecked(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(trimmed)
    ? `${trimmed.replace(" ", "T")}Z`
    : trimmed;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function action<K extends keyof InboxReads>(request: { kind: K } & Record<string, unknown>) {
  return invoke<InboxReads[K]>("inbox_action", { request });
}

function calendarSyncError() {
  const t = currentText();
  return t("Check the calendar sync.", "캘린더 동기화를 확인해 주세요.");
}
export async function nativeInbox(): Promise<InboxState> {
  const orgs = visibleOrganizations().map((row) => row.id);
  const [agenda, groups] = await Promise.all([
    action({ kind: "calendarAgenda", organizations: orgs }),
    Promise.all(
      orgs.map(async (org) => {
        const sources = (await action({ kind: "sources", organization: org })).map((row) => ({
          ...row,
          ...sourceIdentity.parse(row),
        }));
        const items: InboxNotice[] = [];
        for (let offset = 0; ; offset += 100) {
          const rows = await action({
            kind: "list",
            organization: org,
            offset,
            search: "",
            unread: false,
            includeHidden: false,
          });
          items.push(...rows);
          if (rows.length < 100) break;
        }
        return { org, sources, items };
      }),
    ),
  ]);
  const sources: NotificationSource[] = [];
  const items: Notice[] = [];
  for (const group of groups) {
    for (const row of group.sources)
      sources.push({
        id: row.id,
        org: group.org,
        label: row.name,
        service: row.service === "calendar" ? "google-calendar" : row.service,
        accountId: row.account ?? "",
        targets: row.target ? [row.target] : [],
        enabled: row.enabled ?? true,
        lastChecked: parseLastChecked(row.lastChecked),
        error: agenda.unavailable.includes(row.name) ? calendarSyncError() : null,
      });
    const byId = new Map(group.sources.map((row) => [row.id, row]));
    for (const row of group.items) {
      const src = byId.get(row.source);
      if (!src || src.service === "calendar") continue;
      items.push({
        id: String(row.id),
        sourceId: src.id,
        service: src.service,
        org: group.org,
        title: row.title,
        body: row.body,
        url: typeof row.url === "string" ? row.url : "",
        timestamp:
          typeof row.timestamp === "number" && Number.isFinite(row.timestamp) && row.timestamp > 0
            ? new Date(row.timestamp * 1000).toISOString()
            : "",
        read: !row.unread,
        archived: row.archived ?? false,
        ...mapInboxNoticeMeta(src.service, row),
      });
    }
  }
  for (const e of agenda.events)
    items.push({
      id: String(e.id),
      sourceId: e.source,
      service: "google-calendar",
      org: e.org,
      title: e.title,
      body: formatCalendarTime({ startAt: e.starts, endAt: e.ends, allDay: e.allDay }, e.when),
      url: "",
      timestamp: new Date(e.starts * 1000).toISOString(),
      read: e.read,
      archived: false,
      important: true,
      reason: "calendar",
    });
  return { sources, items };
}
