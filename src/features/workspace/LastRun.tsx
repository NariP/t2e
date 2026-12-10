import { useState } from "react";
import { query } from "./api";
type Record = { runner: string; model: string; effort: string | null };
export function LastRun({ id, ko }: { id: string; ko: boolean }) {
  const [value, show] = useState<Record | null>(null);
  const [error, fail] = useState("");
  return (
    <details
      onToggle={(event) => {
        if (!event.currentTarget.open) return;
        fail("");
        void query<{ lastRun: Record | null }>({ kind: "thread", id })
          .then((row) => show(row.lastRun))
          .catch((e) => fail(String(e)));
      }}
    >
      <summary>{ko ? "최근 실행 설정" : "Latest run settings"}</summary>
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        <p>
          {value
            ? [value.runner, value.model, value.effort].filter(Boolean).join(" · ")
            : ko
              ? "기록된 실행이 없어요."
              : "No recorded run."}
        </p>
      )}
    </details>
  );
}
