import { perWorkspace } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import type { TodayOverview } from "@/lib/ipc.generated";
import { signals } from "@/lib/signals";
import { call, nativeWorkspace } from "@/lib/workspace";
import { useEffect, useState } from "react";
export type Overview = TodayOverview;

export const activityKey = perWorkspace((data) =>
  [
    data.projects.length,
    data.botsRevision ?? 0,
    data.suggestions?.length ?? 0,
    ...data.sessions.map((s) => `${s.id}:${s.status}:${s.title}:${s.archived}`),
  ].join("|"),
);
export function useTodayOverview(key: string) {
  const [nonce, setNonce] = useState(0);
  const refresh = () => setNonce((n) => n + 1);
  signals.recordsChange.useOn(refresh);
  useEffect(() => {
    let pending: number | undefined;
    const stop = signals.noticeChange.on(() => {
      window.clearTimeout(pending);
      pending = window.setTimeout(() => setNonce((n) => n + 1), 100);
    });
    return () => {
      stop();
      window.clearTimeout(pending);
    };
  }, []);
  const [snapshot, setSnapshot] = useState<{ key: string; nonce: number; value: TodayOverview }>();
  const [overviewError, setError] = useState("");
  useEffect(() => {
    if (!nativeWorkspace) return;
    let live = true;
    call("today_overview", { organization: null })
      .then((value) => {
        if (!live) return;
        setSnapshot({ key, nonce, value });
        setError("");
      })
      .catch((e) => {
        if (live)
          setError(
            errorMessage(e, {
              en: "Could not load open threads.",
              ko: "미결을 불러오지 못했어요.",
            }),
          );
      });
    return () => {
      live = false;
    };
  }, [key, nonce]);
  return { overview: snapshot?.value, overviewError, refresh };
}
