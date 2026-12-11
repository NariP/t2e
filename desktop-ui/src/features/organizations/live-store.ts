import { useSyncExternalStore } from "react";
export function liveStore<T>(
  repo: { read(): Promise<T>; update(change: (s: T) => T): Promise<T> },
  topic: string,
) {
  const listeners = new Set<() => void>();
  let snapshot: { value: T | null; error: string | null } = {
    value: null,
    error: null,
  };
  let channel: BroadcastChannel | undefined;
  let nextGeneration = 0;

  function publish(state: typeof snapshot) {
    if (JSON.stringify(state) === JSON.stringify(snapshot)) return false;
    snapshot = state;
    for (const notify of listeners) notify();
    return true;
  }

  async function reload() {
    const generation = ++nextGeneration;
    try {
      const directory = await repo.read();
      if (generation === nextGeneration) publish({ value: directory, error: null });
    } catch (error) {
      if (generation === nextGeneration) publish({ value: null, error: String(error) });
    }
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1) {
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel(topic);
        channel.onmessage = () => void reload();
      }
      void reload();
    }
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        channel?.close();
        channel = undefined;
      }
    };
  }

  function useValue() {
    return useSyncExternalStore(subscribe, () => snapshot);
  }

  async function update(change: (s: T) => T) {
    const directory = await repo.update(change);
    ++nextGeneration;
    if (!publish({ value: directory, error: null })) return directory;
    if (channel) channel.postMessage(null);
    else if (typeof BroadcastChannel !== "undefined") {
      const sender = new BroadcastChannel(topic);
      sender.postMessage(null);
      sender.close();
    }
    return directory;
  }

  return { useValue, update, reload, subscribe, getSnapshot: () => snapshot };
}
