import type { Org, Page } from "../app/navigation";
import type { Provider } from "./providers";

export type Destination = {
  page: Page;
  org: Org;
  botId?: string;
  tab?: string;
  projectId?: string;
  sessionId?: string;
  paneId?: string;
  provider?: Provider;
};

export type NavigationHistory = { entries: Destination[]; index: number };
export const historyLimit = 50;
export const emptyHistory: NavigationHistory = { entries: [], index: -1 };

function samePlace(a: Destination, b: Destination) {
  if (a.page !== b.page || a.org !== b.org) return false;
  if (a.botId !== b.botId || a.tab !== b.tab) return false;
  if (a.projectId !== b.projectId || a.sessionId !== b.sessionId) return false;
  if (!a.projectId || a.sessionId) return true;
  return a.paneId === b.paneId;
}

function completesPane(previous: Destination, next: Destination) {
  const isSameDesk =
    previous.page === "projects" && next.page === "projects" && previous.org === next.org;
  if (!isSameDesk || previous.sessionId) return false;
  if (!previous.projectId) return true;
  return previous.paneId === next.paneId && previous.projectId === next.projectId;
}

export function visit(history: NavigationHistory, next: Destination): NavigationHistory {
  const { entries, index } = history;
  const current = entries[index];
  if (current && samePlace(current, next)) return history;
  const replace = current && completesPane(current, next);
  const previous = entries.slice(0, replace ? index : index + 1);
  const hasNewSession = replace && next.sessionId && next.paneId;
  if (hasNewSession) {
    for (const [i, entry] of previous.entries()) {
      if (entry.paneId === next.paneId && completesPane(entry, next)) previous[i] = next;
    }
  }
  const updated = [...previous, next].slice(-historyLimit);
  return { entries: updated, index: updated.length - 1 };
}

export function neighbor(
  { entries, index }: NavigationHistory,
  direction: -1 | 1,
  available: (entry: Destination) => boolean,
) {
  const current = entries[index];
  if (!current) return -1;
  for (let i = index + direction; i >= 0 && i < entries.length; i += direction) {
    const target = entries[i];
    if (!target || samePlace(current, target)) continue;
    if (available(target)) return i;
  }
  return -1;
}
