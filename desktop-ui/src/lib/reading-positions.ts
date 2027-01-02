import {
  type RefObject,
  createContext,
  useCallback,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type RecordSource, captureSourceTarget } from "./capture-records";
import { followsBottom } from "./follow-bottom";
import { historyLimit } from "./navigation-history";
import { signals } from "./signals";
export const ReadingPositions = createContext<Map<string, number> | null>(null);

export function useTranscriptFollow(
  scrollRef: RefObject<HTMLDivElement | null>,
  stickRef: RefObject<boolean>,
  identity: string,
  revision: unknown,
) {
  const jumpingTo = (id: string) => {
    const target = captureSourceTarget();
    return !!target && id.includes(target.sessionId);
  };
  const [mark, setMark] = useState<{ identity: string; away: boolean } | null>(null);
  const away = mark?.identity === identity ? mark.away : jumpingTo(identity);
  const setAway = useCallback((value: boolean) => setMark({ identity, away: value }), [identity]);
  const positions = useContext(ReadingPositions);
  const pending = useRef<number | undefined>(undefined);
  const seen = useRef({ top: 0, height: 0 });
  const resume = useCallback(() => {
    const el = scrollRef.current;
    const top = pending.current;
    if (!el || top === undefined) return;
    el.scrollTop = top;
    if (Math.abs(el.scrollTop - top) < 1) pending.current = undefined;
  }, [scrollRef]);
  const latest = useCallback(() => {
    pending.current = undefined;
    positions?.delete(identity);
    stickRef.current = true;
    setAway(false);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [scrollRef, stickRef, setAway, positions, identity]);
  signals.captureSource.useOn((detail) => {
    const target = detail as RecordSource | undefined;
    if (target?.messageId && identity.includes(target.sessionId)) {
      pending.current = undefined;
      stickRef.current = false;
      setAway(true);
    }
  });
  const jumpingNow = useEffectEvent(jumpingTo);
  useLayoutEffect(() => {
    pending.current = positions?.get(identity);
    stickRef.current = pending.current === undefined;
    if (pending.current !== undefined) setAway(true);
  }, [positions, identity, stickRef, setAway]);
  useLayoutEffect(() => {
    if (jumpingNow(identity)) {
      pending.current = undefined;
      stickRef.current = false;
      return;
    }
    if (!stickRef.current) {
      if (revision) resume();
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (stickRef.current) latest();
    });
    return () => cancelAnimationFrame(frame);
  }, [identity, revision, latest, stickRef, resume]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !identity) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (!stickRef.current) return resume();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (stickRef.current) latest();
      });
    });
    for (const child of el.children) observer.observe(child);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [identity, latest, scrollRef, stickRef, resume]);
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.clientHeight;
    const isWaitingForContent =
      pending.current !== undefined && pending.current > bottom && el.scrollTop >= bottom - 1;
    if (isWaitingForContent) return;
    stickRef.current = followsBottom(stickRef.current, seen.current, {
      top: el.scrollTop,
      height: el.scrollHeight,
      bottom,
    });
    seen.current = { top: el.scrollTop, height: el.scrollHeight };
    if (positions && identity) {
      pending.current = undefined;
      positions.delete(identity);
      if (!stickRef.current) positions.set(identity, el.scrollTop);
      const first = positions.keys().next();
      if (positions.size > historyLimit && !first.done) positions.delete(first.value);
    }
    setAway(!stickRef.current);
  };
  return { away, latest, onScroll };
}
