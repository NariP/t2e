import { listen } from "@tauri-apps/api/event";
import { type RefObject, useEffect, useMemo, useState } from "react";
import { ignoreOptional } from "./error-text.ts";
import { mark } from "./jank-probe";
import { type ReplyUpdate, collectReply, visibleMessages } from "./live-reply";
import { signals } from "./signals";
import { useWindowVisible } from "./use-event";
import { type Session, call, nativeWorkspace, remoteWorkspace } from "./workspace";

function subscribe(id: string, receive: (update: ReplyUpdate) => void) {
  let closed = false;
  const cleanups: (() => void)[] = [];
  type Frame = ReplyUpdate & { sequence: number };
  type Delta = {
    sessionId: string;
    runId: string;
    updatedAt: string;
    sequence: number;
    text: string;
    reset: boolean;
    done: boolean;
  };
  let frame: Frame | null = null;
  let revision = 0;
  const deliver = (next: Frame) => {
    frame = next;
    receive(next);
  };
  async function snapshot() {
    const at = ++revision;
    const value = await call<Frame | null>("reply_snapshot", { sessionId: id });
    if (!closed && at === revision && value) deliver(value);
  }
  async function start() {
    const handlers = await Promise.allSettled([
      listen<Delta>(
        "t2e:renderer-reply",
        ({ payload: d }) => {
          if (closed || d.sessionId !== id) return;
          revision++;
          if (d.done) {
            frame = null;
            signals.workspaceChange.send();
            receive({
              sessionId: id,
              runId: d.runId,
              updatedAt: d.updatedAt,
              messages: [],
              ended: true,
            });
            return;
          }
          if (
            !d.reset &&
            ((frame?.runId !== d.runId && d.sequence !== 1) ||
              (frame?.runId === d.runId && d.sequence !== frame.sequence + 1))
          ) {
            ignoreOptional(snapshot());
            return;
          }
          const before =
            frame?.runId === d.runId && !d.reset ? (frame.messages[0]?.text ?? "") : "";
          deliver({
            sessionId: id,
            runId: d.runId,
            updatedAt: d.updatedAt,
            sequence: d.sequence,
            messages: [{ id: `live:${d.runId}`, role: "assistant", text: before + d.text }],
          });
        },
        { target: "main" },
      ),
    ]);
    for (const handler of handlers)
      if (handler.status === "fulfilled") {
        if (closed) handler.value();
        else cleanups.push(handler.value);
      }
    if (!closed) await snapshot();
  }
  if (remoteWorkspace) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = () => {
      ignoreOptional(
        snapshot().finally(() => {
          if (!closed) timer = setTimeout(poll, 750);
        }),
      );
    };
    poll();
    cleanups.push(() => clearTimeout(timer));
  } else ignoreOptional(start());
  return () => {
    closed = true;
    for (const stop of cleanups) stop();
  };
}

export function useLiveReply(session: Session, scroll: RefObject<HTMLDivElement | null>) {
  const [live, setLive] = useState<ReplyUpdate | null>(null);
  const shown = useWindowVisible();
  const active = !remoteWorkspace || session.status === "running";
  useEffect(() => {
    const viewport = scroll.current;
    if (!active || !nativeWorkspace || !viewport || !shown) return;
    let stop: (() => void) | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry) return;
      if (!entry.isIntersecting) {
        stop?.();
        stop = undefined;
        return;
      }
      if (!stop)
        stop = subscribe(session.id, (update) => {
          mark("reply-stream");
          setLive((old) => collectReply(old, update));
        });
    });
    observer.observe(viewport);
    return () => {
      observer.disconnect();
      stop?.();
    };
  }, [active, session.id, scroll, shown]);
  return useMemo(() => visibleMessages(session, live), [session, live]);
}
