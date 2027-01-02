import { useCallback, useSyncExternalStore } from "react";
import { readStored, writeStored } from "./stored.ts";
const pending = new Map<string, { value: string; timer: ReturnType<typeof setTimeout> }>();
export function flushDraft(key: string) {
  const item = pending.get(key);
  if (!item) return;
  clearTimeout(item.timer);
  pending.delete(key);
  writeStored(key, item.value || null);
}
export function saveDraft(key: string, value: string) {
  const old = pending.get(key);
  const changed = (old?.value ?? readStored(key) ?? "") !== value;
  if (old) clearTimeout(old.timer);
  pending.set(key, { value, timer: setTimeout(() => flushDraft(key), 1200) });
  if (!value) flushDraft(key);
  if (changed) for (const notify of listeners.get(key) ?? []) notify();
}
export function readDraft(key: string) {
  return pending.get(key)?.value ?? readStored(key);
}
export function clearDraft(key: string) {
  saveDraft(key, "");
}
const listeners = new Map<string, Set<() => void>>();
export function updateDraft(key: string, change: (current: string) => string) {
  saveDraft(key, change(readDraft(key) ?? ""));
}
function useSubscription(key: string | undefined) {
  return useCallback(
    (notify: () => void) => {
      if (key === undefined) return () => {};
      const group = listeners.get(key) ?? new Set<() => void>();
      listeners.set(key, group);
      group.add(notify);
      return () => {
        group.delete(notify);
        if (!group.size) listeners.delete(key);
      };
    },
    [key],
  );
}
export function useDraftText(key: string) {
  return useSyncExternalStore(useSubscription(key), () => readDraft(key) ?? "");
}
export function useHasDraft(key: string | undefined) {
  return useSyncExternalStore(
    useSubscription(key),
    () => key !== undefined && !!readDraft(key)?.trim(),
  );
}
export function flushDrafts() {
  for (const key of pending.keys()) flushDraft(key);
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushDrafts);
  window.addEventListener("blur", flushDrafts);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushDrafts();
  });
}
