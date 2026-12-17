import { useState } from "react";
import { ignoreOptional } from "./error-text";
import type { Progress } from "./task-now";
import { useVisibleInterval } from "./use-event";
import { call } from "./workspace";

export function useTaskProgress(id: string | undefined, on: boolean) {
  const [progress, setProgress] = useState<Progress>();
  useVisibleInterval(
    () => {
      if (!id) return;
      ignoreOptional(
        call<Record<string, Progress>>("task_progress", { ids: [id] }).then((rows) =>
          setProgress(rows[id]),
        ),
      );
    },
    3000,
    { on: on && !!id },
  );
  return progress;
}
