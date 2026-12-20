import { signals } from "./signals";
import { readStored, readStoredJson, writeStoredJson } from "./stored";
import { call, nativeWorkspace, poll } from "./workspace";
const changed = (key: string) => signals.recordsChange.send(key);
export async function readRecords<T>(key: string, fallback: T): Promise<T> {
  if (nativeWorkspace) {
    const stored = await poll("read_app_data", { key });
    return (stored as T | null) ?? fallback;
  }
  return readStoredJson<T | null>(`t2e.${key}`, null) ?? fallback;
}
export async function saveRecords(key: string, value: unknown) {
  if (nativeWorkspace) {
    await call("save_app_data", { key, value });
    return;
  }
  writeStoredJson(`t2e.${key}`, value);
  changed(key);
}
export async function mutateRecord<T extends { id: string }>(
  key: string,
  id: string,
  value: T | null,
  expected: T | null,
): Promise<T[]> {
  if (nativeWorkspace) {
    const stored = await call("mutate_app_record", { key, id, value, expected });
    return stored as T[];
  }
  const current: T[] = JSON.parse(readStored(`t2e.${key}`) || "[]");
  if (JSON.stringify(current.find((v) => v.id === id) || null) !== JSON.stringify(expected))
    throw new Error(
      "다른 화면에서 변경된 기록입니다. 새로 불러온 내용을 확인한 뒤 다시 저장해 주세요.",
    );
  const result = current.filter((v) => v.id !== id);
  if (value) result.push(value);
  writeStoredJson(`t2e.${key}`, result);
  changed(key);
  return result;
}
export function watchRecords(key: string, refresh: () => void) {
  const storage = (e: StorageEvent) => {
    if (e.key === `t2e.${key}`) refresh();
  };
  const visible = () => {
    if (!document.hidden) refresh();
  };
  const timer = nativeWorkspace ? setInterval(visible, 5000) : undefined;
  const unwatch = signals.recordsChange.on((changedKey) => {
    if (changedKey === key) refresh();
  });
  window.addEventListener("storage", storage);
  window.addEventListener("focus", visible);
  document.addEventListener("visibilitychange", visible);
  return () => {
    clearInterval(timer);
    unwatch();
    window.removeEventListener("storage", storage);
    window.removeEventListener("focus", visible);
    document.removeEventListener("visibilitychange", visible);
  };
}
