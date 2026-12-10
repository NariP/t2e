import { create } from "zustand";
import { optionalSync } from "./error-text.ts";
const useValues = create<Record<string, string | null>>(() => ({}));
function raw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function readStored(key: string): string | null {
  const kept = useValues.getState()[key];
  return kept !== undefined ? kept : raw(key);
}
export function writeStored(key: string, value: string | null) {
  optionalSync(() =>
    value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value),
  );
  useValues.setState({ [key]: value });
}
export function readStoredJson<T>(key: string, fallback: T): T {
  const text = readStored(key);
  if (text === null) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}
export function writeStoredJson(key: string, value: unknown) {
  writeStored(key, JSON.stringify(value));
}
if (typeof window !== "undefined")
  window.addEventListener("storage", (event) => {
    if (event.key) useValues.setState({ [event.key]: event.newValue });
  });
export function useStored(key: string, fallback = ""): [string, (value: string | null) => void] {
  const value = useValues((values) => (key in values ? values[key] : raw(key)));
  return [value ?? fallback, (next) => writeStored(key, next)];
}
export function watchStored(key: string, onChange: (value: string | null) => void) {
  let last = readStored(key);
  return useValues.subscribe(() => {
    const next = readStored(key);
    if (next !== last) {
      last = next;
      onChange(next);
    }
  });
}
export function readSession(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
export function writeSession(key: string, value: string | null) {
  optionalSync(() =>
    value === null ? sessionStorage.removeItem(key) : sessionStorage.setItem(key, value),
  );
}
