import { useEffect, useState } from "react";
import { type Memory, call } from "./workspace";
const none: Memory[] = [];
export function useProjectMemories(
  projectId: string | undefined,
  revision: number | undefined,
  enabled = true,
): Memory[] {
  const [state, setState] = useState<{ projectId?: string; rows: Memory[] }>({ rows: none });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    if (!enabled || !projectId) return;
    let live = true;
    void call<Memory[]>("project_memories", { projectId })
      .then((rows) => {
        if (live) setState({ projectId, rows });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [projectId, enabled, revision]);
  return enabled && state.projectId === projectId ? state.rows : none;
}
