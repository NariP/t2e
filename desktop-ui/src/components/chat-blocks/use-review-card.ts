import { attempt } from "@/lib/attempt";
import { optionalRead } from "@/lib/error-text";
import type { Signal } from "@/lib/signals";
import { currentText } from "@/lib/translation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { StatusTone } from "../ui/status-badge";

export type ReviewBadge = { tone: StatusTone; label: string };

export function reviewBadge(failed: boolean, state: ReviewBadge | null): ReviewBadge | null {
  if (!failed) return state;
  const t = currentText();
  return { tone: "error", label: t("Needs checking again", "다시 확인 필요") };
}

type Failure<A extends string> = { action: A; error: unknown };

type Options<T> = {
  reloadOn?: Signal<void>;
  reloadWhile?: (review: T) => boolean;
};

export function useReviewCard<T, A extends string = "decide">(
  read: (key: string) => Promise<T>,
  key: string,
  { reloadOn, reloadWhile }: Options<T> = {},
) {
  const [review, setReview] = useState<T | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [failure, setFailure] = useState<Failure<A> | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const live = useRef(true);

  const load = useCallback(async () => {
    await attempt(
      async () => {
        const next = await read(key);
        if (!live.current) return;
        setReview(next);
        setLoadError(null);
      },
      (e) => {
        if (live.current) setLoadError(e);
      },
    );
  }, [read, key]);

  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, [load]);

  const watching = !!reloadOn && review !== null && (reloadWhile?.(review) ?? true);
  useEffect(() => {
    if (!watching || !reloadOn) return;
    return reloadOn.on(() => void load());
  }, [watching, reloadOn, load]);

  const isLive = useCallback(() => live.current, []);

  const update = useCallback((next: T | ((prev: T | null) => T | null)) => {
    if (live.current) setReview(next);
  }, []);

  const fail = useCallback((action: A, error: unknown) => {
    if (live.current) setFailure({ action, error });
  }, []);

  const refresh = useCallback(async () => {
    const next = await optionalRead(read(key));
    if (next && live.current) setReview(next);
  }, [read, key]);

  const run = useCallback(
    async (action: A, work: () => Promise<void>, recover?: () => Promise<void>) => {
      if (lock.current) return;
      lock.current = true;
      setBusy(true);
      setFailure(null);
      await attempt(
        work,
        async (e) => {
          if (live.current) setFailure({ action, error: e });
          await recover?.();
        },
        () => {
          lock.current = false;
          if (live.current) setBusy(false);
        },
      );
    },
    [],
  );

  return {
    review,
    loadError,
    failure,
    busy,
    reload: load,
    refresh,
    update,
    fail,
    run,
    live: isLive,
  };
}
