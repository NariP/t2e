import { useSyncExternalStore } from "react";

type Space = { tabs: { id: string; url: string }[]; selected?: string };
let spaces: Record<string, Space> = {};
const listeners = new Set<() => void>();
const same = (a: string, b: string) => URL.parse(a)?.href === URL.parse(b)?.href;
export function publishBrowserTabs(org: string, space: Space | null) {
  const next = { ...spaces };
  if (space) next[org] = space;
  else delete next[org];
  spaces = next;
  for (const listener of listeners) listener();
}
export function currentBrowserTab(org: string) {
  const space = spaces[org];
  return space?.tabs.find((t) => t.id === space.selected && t.url)?.id ?? null;
}
export function matchingBrowserTab(org: string, url: string) {
  const space = spaces[org];
  const matches = space?.tabs.filter((t) => same(t.url, url)) ?? [];
  return (
    matches.find((t) => t.id === space?.selected)?.id ??
    (matches.length === 1 ? (matches[0]?.id ?? null) : null)
  );
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function useMatchingBrowserTab(org: string, url: string) {
  return useSyncExternalStore(subscribe, () => matchingBrowserTab(org, url));
}
