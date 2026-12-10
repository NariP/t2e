import { readStored, useStored, watchStored, writeStored } from "./stored";
const KEY = "t2e.debug";
export const debugOn = () => readStored(KEY) === "1";
export const watchDebug = (onChange: (on: boolean) => void) =>
  watchStored(KEY, (value) => onChange(value === "1"));
export function useDebug(): [boolean, (on: boolean) => void] {
  const [value, set] = useStored(KEY);
  return [value === "1", (on) => set(on ? "1" : null)];
}
export const setDebug = (on: boolean) => writeStored(KEY, on ? "1" : null);
