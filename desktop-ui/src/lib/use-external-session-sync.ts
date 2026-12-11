import { clearFailure, notifyFailure } from "@/components/ui/toast";
import { attempt } from "@/lib/attempt";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import { errorMessage, ignoreOptional } from "./error-text.ts";
import { useDocumentEvent, useInterval, useWindowEvent } from "./use-event";
import { type Session, call, nativeWorkspace } from "./workspace";

const pending = new Map<string, Promise<{ status: string; added: number }>>();
const UNLINKED = "외부 대화와 이어지는 지점을 찾지 못했어요. 기존 기록은 유지했어요.";
function report(id: string, error?: unknown) {
  const key = `external-sync:${id}`;
  if (error === undefined || errorMessage(error, "", "ko") === UNLINKED) clearFailure(key);
  else
    notifyFailure(key, error, {
      ko: "외부 대화를 갱신하지 못했어요.",
      en: "Couldn't refresh the external conversation.",
    });
}
export function useExternalSessionSync(session: Session | undefined, onUpdated: () => unknown) {
  const updated = useRef(onUpdated);
  useLayoutEffect(() => {
    updated.current = onUpdated;
  });
  const id = session?.id;
  const remoteId = session?.remoteId;
  const provider = session?.provider;
  const idle =
    !!session &&
    !["running", "waiting", "queued"].includes(session.status) &&
    !session.followUps?.length;
  const on = nativeWorkspace && !!id && !!remoteId && idle;
  const watch = useRef({ round: 0, last: 0 });
  async function sync() {
    const round = watch.current.round;
    const alive = () => watch.current.round === round;
    if (!on || !id || document.hidden || Date.now() - watch.current.last < 3000) return;
    watch.current.last = Date.now();
    let request = pending.get(id);
    if (!request) {
      request = call("sync_external_session", { sessionId: id });
      pending.set(id, request);
      ignoreOptional(request.finally(() => pending.delete(id)));
    }
    return await attempt(
      async () => {
        const result = await request;
        if (alive()) {
          report(id);
          if (result.status === "updated") await updated.current();
        }
      },
      (e) => {
        if (alive()) report(id, e);
      },
    );
  }
  const syncFirst = useEffectEvent(() => {
    void sync();
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    if (!on) return;
    const w = watch;
    syncFirst();
    return () => {
      w.current = { round: w.current.round + 1, last: 0 };
    };
  }, [on, id, remoteId, provider, idle]);
  useWindowEvent(
    "focus",
    () => {
      void sync();
    },
    { on },
  );
  useDocumentEvent(
    "visibilitychange",
    () => {
      void sync();
    },
    { on },
  );
  useEffect(() => {
    const bridge = (window as Window & { __TAURI_INTERNALS__?: { transformCallback?: unknown } })
      .__TAURI_INTERNALS__;
    if (!on || !isTauri() || typeof bridge?.transformCallback !== "function") return;
    let active = true;
    const stop = listen("external-log-changed", () => {
      if (active) void updated.current();
    });
    ignoreOptional(stop);
    return () => {
      active = false;
      ignoreOptional(stop.then((unsubscribe) => unsubscribe()));
    };
  }, [on]);
  useInterval(
    () => {
      void sync();
    },
    60000,
    on,
  );
}
