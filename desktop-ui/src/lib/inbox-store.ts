import { useMemo } from "react";
import { useStore } from "zustand";
import { type CalendarTiming, formatCalendarTime } from "./calendar-agenda";
import { hidesOrg, useHide } from "./hide-mode";
import { ALL, visibleIn } from "./orgs.ts";
import { createPollStore } from "./poll-store";
import { call, nativeWorkspace } from "./workspace";

export type NotificationSource = {
  keepClassifiedMail?: boolean;
  id: string;
  org: string;
  service: string;
  accountId: string;
  label: string;
  targets: string[];
  enabled: boolean;
  lastChecked: string | null;
  error: string | null;
};
export type Notice = {
  summary?: {
    status: "ready" | "failed";
    request: string;
    action: string | null;
    evidence?: string;
    model: string;
    updatedAt: string;
  };
  context?: {
    sender: string;
    location: string;
    kind: string;
    mentionedYou: boolean | null;
    topic?: string;
  };
  classification?: {
    label: string;
    confidence: number;
    rule?: boolean;
    needsReply?: boolean;
    score?: number;
    learned?: string;
  };
  id: string;
  sourceId: string;
  org: string;
  service: string;
  title: string;
  body: string;
  url: string;
  timestamp: string;
  calendarTiming?: CalendarTiming;
  important: boolean;
  reason: string;
  read: boolean;
  archived: boolean;
};
export type InboxState = {
  sources: NotificationSource[];
  items: Notice[];
  collector?: { checkedAt: string; enabledSources: number; errors: number } | null;
};
const empty: InboxState = { sources: [], items: [] };
const store = createPollStore(
  empty,
  () =>
    nativeWorkspace
      ? call("inbox_state", { org: "all" }).then((state) => ({
          ...state,
          items: state.items.map((notice) =>
            notice.calendarTiming
              ? { ...notice, body: formatCalendarTime(notice.calendarTiming, notice.body) }
              : notice,
          ),
        }))
      : Promise.resolve(
          import.meta.env.MODE === "preview"
            ? ((window as Window & { t2ePreview?: { inbox: InboxState } }).t2ePreview?.inbox ??
                empty)
            : empty,
        ),
  () => (document.hidden ? 60000 : 15000),
);
export const refreshInbox = store.refresh;
export { isTodayUnread } from "./notice-policy";
export function useInbox(org: string) {
  const snapshot = useStore(store);
  const hide = useHide();
  const state = useMemo(() => {
    const shown = (n: { org: string }) => !hidesOrg(hide, n.org) && visibleIn(n.org, org);
    return org === ALL && !hide.on
      ? snapshot.data
      : {
          ...snapshot.data,
          sources: snapshot.data.sources.filter(shown),
          items: snapshot.data.items.filter(shown),
        };
  }, [org, snapshot.data, hide]);
  return { state, error: snapshot.error, refresh: refreshInbox };
}
window.addEventListener("focus", () => {
  if (nativeWorkspace) void refreshInbox();
});
