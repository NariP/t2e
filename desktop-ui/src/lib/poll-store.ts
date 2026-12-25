import { type StoreApi, createStore } from "zustand/vanilla";
import { errorMessage } from "./error-text.ts";
import { mark } from "./jank-probe.ts";
import { watchVisible } from "./use-event.ts";
export type Polled<T> = { data: T; error: string };
export type PollStore<T> = StoreApi<Polled<T>> & {
  getSnapshot: () => Polled<T>;
  refresh: () => Promise<void>;
};
export type LiveSource = {
  on: (changed: () => void) => () => void;
  ready?: (onReady: () => void) => () => void;
  slow: () => number;
};
export function createPollStore<T>(
  initial: T,
  read: () => Promise<T>,
  interval: () => number,
  identityOnly = false,
  live?: LiveSource,
): PollStore<T> {
  const store = createStore<Polled<T>>(() => ({ data: initial, error: "" }));
  let serialized = identityOnly ? "" : JSON.stringify(initial);
  let pending: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watchers = 0;
  let heard = false;
  let again = false;
  let stop: (() => void) | undefined;
  let stopVisibility: (() => void) | undefined;
  let stopReady: (() => void) | undefined;
  function publish(next: Polled<T>) {
    const started = performance.now();
    store.setState(next, true);
    mark(`store:${watchers}`, performance.now() - started);
  }
  function schedule() {
    if (timer) clearTimeout(timer);
    if (watchers)
      timer = setTimeout(
        () => {
          timer = undefined;
          void refresh();
        },
        heard && live ? live.slow() : interval(),
      );
  }
  const hidden = () => typeof document !== "undefined" && document.hidden;
  function visibility() {
    if (hidden()) {
      again = false;
      schedule();
    } else if (pending) again = true;
    else void refresh();
  }
  function changed() {
    heard = true;
    if (hidden()) return;
    if (pending) again = true;
    else void refresh();
  }
  function ready() {
    if (heard) return;
    heard = true;
    if (!pending && timer) schedule();
  }
  function refresh(): Promise<void> {
    if (pending) return pending;
    pending = read()
      .then((data) => {
        const now = store.getState();
        if (data === now.data && !now.error) return;
        const next = identityOnly ? "" : JSON.stringify(data);
        if (identityOnly || next !== serialized || now.error) {
          serialized = next;
          publish({ data, error: "" });
        }
      })
      .catch((e) => {
        const error = errorMessage(e, {
          en: "Couldn't load the latest content.",
          ko: "최신 내용을 불러오지 못했어요.",
        });
        const now = store.getState();
        if (error !== now.error) publish({ ...now, error });
      })
      .finally(() => {
        pending = undefined;
        if (again && watchers) {
          again = false;
          void refresh();
        } else schedule();
      });
    return pending;
  }
  const subscribe: typeof store.subscribe = (listener) => {
    const off = store.subscribe(listener);
    watchers += 1;
    if (watchers === 1) {
      if (live && typeof document !== "undefined") stopVisibility = watchVisible(visibility);
      stop = live?.on(changed);
      stopReady = live?.ready?.(ready);
      void refresh();
    }
    return () => {
      off();
      watchers -= 1;
      if (!watchers) {
        stopVisibility?.();
        stopVisibility = undefined;
        stop?.();
        stop = undefined;
        stopReady?.();
        stopReady = undefined;
        again = false;
        if (timer) clearTimeout(timer);
        timer = undefined;
      }
    };
  };
  return { ...store, subscribe, getSnapshot: store.getState, refresh };
}
