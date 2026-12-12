import { useEffect, useState } from "react";
import { ignoreOptional } from "./error-text.ts";
import { type Memory, call } from "./workspace";
const none: Memory[] = [];
export function useProjectMemories(
  projectId: string | undefined,
  revision: number | undefined,
  enabled = true,
): Memory[] {
  const loadKey = enabled && projectId ? `${projectId}\n${revision ?? ""}` : "";
  const [state, setState] = useState<{ key: string; projectId?: string; rows: Memory[] }>({
    key: "",
    rows: none,
  });
  useEffect(() => {
    if (!loadKey || !projectId) return;
    let live = true;
    ignoreOptional(
      call<Memory[]>("project_memories", { projectId }).then((rows) => {
        if (live) setState({ key: loadKey, projectId, rows });
      }),
    );
    return () => {
      live = false;
    };
  }, [projectId, loadKey]);
  return enabled && state.projectId === projectId ? state.rows : none;
}
