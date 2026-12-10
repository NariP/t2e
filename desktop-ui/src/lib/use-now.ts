import { useSyncExternalStore } from "react";
type Clock = {
  read: () => number;
  subscribe: (notify: () => void) => () => void;
  wake: () => void;
};
const hidden = () => typeof document !== "undefined" && document.hidden;
function createClock(every: number): Clock {
  let at = Date.now();
  let timer: ReturnType<typeof setInterval> | undefined;
  const listeners = new Set<() => void>();
  const tick = () => {
    at = Date.now();
    for (const notify of [...listeners]) notify();
  };
  const sync = () => {
    const run = listeners.size > 0 && !hidden();
    if (run && timer === undefined) timer = setInterval(tick, every);
    else if (!run && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
  return {
    read: () => {
      if (!listeners.size && Date.now() - at >= every) at = Date.now();
      return at;
    },
    subscribe(notify) {
      listeners.add(notify);
      sync();
      if (timer !== undefined && Date.now() - at >= every) tick();
      return () => {
        listeners.delete(notify);
        sync();
      };
    },
    wake() {
      sync();
      if (timer !== undefined) tick();
    },
  };
}
const clocks = new Map<number, Clock>();
function clockFor(every: number) {
  let clock = clocks.get(every);
  if (!clock) {
    clock = createClock(every);
    clocks.set(every, clock);
  }
  return clock;
}
if (typeof document !== "undefined")
  document.addEventListener("visibilitychange", () => {
    for (const clock of clocks.values()) clock.wake();
  });
const idle = () => () => {};
export function useNow(every: number, on = true) {
  const clock = clockFor(every);
  return useSyncExternalStore(on ? clock.subscribe : idle, clock.read);
}
