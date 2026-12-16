import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { useHide, visibleWorkspace } from "./hide-mode";
import { onChangeEventsReady, onHostEvent } from "./host-events";
import { createPollStore } from "./poll-store";
import { signals } from "./signals";
import { type Workspace, call, nativeWorkspace, remoteWorkspace } from "./workspace";
import { type SyncResponse, createWorkspaceSync } from "./workspace-sync";
const useRunFailures = create<Record<string, string>>(() => ({}));
export function useRunError(thread?: string) {
  const reason = useRunFailures((state) => (thread ? state[thread] : undefined));
  function clear() {
    if (!thread || !reason) return;
    const next = { ...useRunFailures.getState() };
    delete next[thread];
    useRunFailures.setState(next, true);
  }
  return { reason, clear };
}
const empty: Workspace = { projects: [], sessions: [] };
const interests = new Map<string, number>();
const client = createWorkspaceSync((request) => call<SyncResponse>("workspace_sync", { request }));
async function read() {
  if (!nativeWorkspace)
    return import.meta.env.MODE === "preview"
      ? ((window as Window & { t2ePreview?: { workspace: Workspace } }).t2ePreview?.workspace ??
          empty)
      : empty;
  for (;;) {
    const ids = [...interests.keys()].sort();
    const data = await client.read(ids);
    if (ids.join("\0") === [...interests.keys()].sort().join("\0")) return data;
  }
}
export const workspaceLoaded = () =>
  client.isLoaded() || (!nativeWorkspace && import.meta.env.MODE === "preview");
export const workspaceStore = createPollStore(
  empty,
  read,
  () => (document.hidden ? 10000 : 1000),
  true,
  {
    on: (changed) => {
      const stop = onHostEvent("t2e:workspace-changed", changed);
      const stopFailures = onHostEvent("t2e:run-error", ({ thread, reason }) =>
        useRunFailures.setState({ [thread]: reason }),
      );
      return () => {
        stopFailures();
        stop();
      };
    },
    ready: onChangeEventsReady,
    slow: () => (document.hidden ? 120000 : 30000),
  },
);
export function useWorkspaceDetails(ids: string[]) {
  const key = [...new Set(ids.filter(Boolean))].sort().join("\0");
  useEffect(() => {
    if (remoteWorkspace) return;
    const selected = key ? key.split("\0") : [];
    for (const id of selected) interests.set(id, (interests.get(id) || 0) + 1);
    void workspaceStore.refresh();
    return () => {
      for (const id of selected) {
        const count = (interests.get(id) || 1) - 1;
        if (count) interests.set(id, count);
        else interests.delete(id);
      }
      void workspaceStore.refresh();
    };
  }, [key]);
}
window.addEventListener("focus", () => {
  if (nativeWorkspace) void workspaceStore.refresh();
});
signals.workspaceChange.on(() => {
  if (nativeWorkspace) void workspaceStore.refresh();
});
const pausedKeys = new WeakMap<Workspace["sessions"], string>();
function pausedKey(data: Workspace) {
  let key = pausedKeys.get(data.sessions);
  if (key === undefined) {
    key = `${data.projects.map((p) => `${p.id}\u0001${p.name}`).join("\u0002")}\u0003${data.sessions
      .map(
        (s) =>
          `${s.id}\u0001${s.title}\u0001${s.provider}\u0001${s.activities.filter((a) => a.detail.includes("t2e-tool")).length}`,
      )
      .join("\u0002")}`;
    pausedKeys.set(data.sessions, key);
  }
  return key;
}
export function useWorkspaceSnapshot(paused = false) {
  const hide = useHide();
  const snapshot = useStoreWithEqualityFn(
    workspaceStore,
    (state) => state,
    (last, next) =>
      last === next ||
      (paused && last.error === next.error && pausedKey(last.data) === pausedKey(next.data)),
  );
  return useMemo(
    () => ({ ...snapshot, data: visibleWorkspace(snapshot.data, hide) }),
    [snapshot, hide],
  );
}
