import { createContext, useContext, useEffect, useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
const kept = createStore<Record<string, unknown>>(() => ({}));
const disposers = new Map<string, (value: never) => void>();
export function readKept<T>(key: string, initial: T | (() => T)): T {
  if (!(key in kept.getState()))
    kept.setState({ [key]: typeof initial === "function" ? (initial as () => T)() : initial });
  return kept.getState()[key] as T;
}
export function writeKept<T>(key: string, next: T | ((old: T) => T), initial: T | (() => T)) {
  const old = readKept(key, initial);
  const value = typeof next === "function" ? (next as (old: T) => T)(old) : next;
  if (!Object.is(old, value)) kept.setState({ [key]: value });
}
export function onKeptDrop<T>(name: string, dispose: (value: T) => void) {
  disposers.set(name, dispose as (value: never) => void);
}
export function dropKept(scope: string) {
  const all = kept.getState();
  const gone = Object.keys(all).filter((key) => key.startsWith(`${scope}/`));
  if (!gone.length) return;
  kept.setState(
    Object.fromEntries(Object.entries(all).filter(([key]) => !gone.includes(key))),
    true,
  );
  for (const key of gone) disposers.get(key.slice(scope.length + 1))?.(all[key] as never);
}
const Scope = createContext("");
export const KeptScope = Scope.Provider;
export function useKept<T>(
  name: string,
  initial: T | (() => T),
): [T, (next: T | ((old: T) => T)) => void] {
  const scope = useContext(Scope);
  const [own] = useState(() => `own:${crypto.randomUUID()}`);
  const key = `${scope || own}/${name}`;
  readKept(key, initial);
  const value = useStore(kept, (values) => values[key]) as T;
  useEffect(() => {
    if (!scope) return () => dropKept(own);
  }, [scope, own]);
  return [value, (next) => writeKept(key, next, initial)];
}
