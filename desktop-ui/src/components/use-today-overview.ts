import { errorMessage } from "@/lib/error-text";
import type { OpenThreadItem } from "@/lib/open-threads";
import { signals } from "@/lib/signals";
import { call, nativeWorkspace } from "@/lib/workspace";
import { useEffect, useState } from "react";
type DrawerOverview = {
  openThreads?: OpenThreadItem[];
  suggestions?: string[];
};

export type Overview = DrawerOverview & {
  projects: number;
  waiting: number;
  running: number;
  cards: { thread: string; state: string }[];
};

export function useTodayOverview<T extends DrawerOverview = DrawerOverview>(key: string) {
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
  const [snapshot, setSnapshot] = useState<{ key: string; nonce: number; value: T }>();
  const [overviewError, setError] = useState("");
  useEffect(() => {
    if (!nativeWorkspace) return;
    let live = true;
    call<T>("today_overview", { organization: null })
      .then((value) => {
        if (!live) return;
        setSnapshot({ key, nonce, value });
        setError("");
      })
      .catch((e) => {
        if (live) setError(errorMessage(e, "미결을 불러오지 못했어요."));
      });
    return () => {
      live = false;
    };
  }, [key, nonce]);
  return { overview: snapshot?.value, overviewError, refresh };
}
