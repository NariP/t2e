import { useSyncExternalStore } from "react";
import type { ArtifactContext } from "./author";
let current: ArtifactContext | null = null;
const listeners = new Set<() => void>();
export function publishArtifactScope(scope: ArtifactContext | null) {
  if (current?.organization === scope?.organization && current?.project === scope?.project) return;
  current = scope;
  for (const changed of listeners) changed();
}
const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => {
    listeners.delete(changed);
  };
};
export const useArtifactScope = () => useSyncExternalStore(subscribe, () => current);
