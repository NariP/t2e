import { useMemo } from "react";
import { isCompacting } from "./context-usage";
import type { Session } from "./workspace";

export function useComposerSession(session: Session | undefined, provider: string) {
  const enabled = session?.provider === provider;
  const usage = session?.usage;
  const compacting = isCompacting(session);
  const context = useMemo(
    () => (enabled ? { usage, compacting } : undefined),
    [enabled, usage, compacting],
  );
  const id = session?.id;
  const projectId = session?.projectId;
  const title = session?.title;
  const target = useMemo(() => {
    if (id === undefined || projectId === undefined || title === undefined) return undefined;
    return { id, projectId, title };
  }, [id, projectId, title]);
  return { context, target };
}
