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
  if (old) clearTimeout(old.timer);
  pending.set(key, { value, timer: setTimeout(() => flushDraft(key), 250) });
  if (!value) flushDraft(key);
}
export function readDraft(key: string) {
  return pending.get(key)?.value ?? readStored(key);
}
export function clearDraft(key: string) {
  saveDraft(key, "");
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
