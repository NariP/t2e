import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import type { Language } from "../onboarding/model";

type Reply = { thread: string; request: string; reset: boolean; text: string; done: boolean };
export type ConversationContext = {
  used: number | null;
  window: number | null;
  input: number | null;
  cached: number | null;
};
export function ContextSummary({
  value,
  language,
}: { value: ConversationContext | null; language: Language }) {
  const ko = language === "ko";
  const rate = (used: number | null, limit: number | null) =>
    used !== null && limit !== null && limit > 0
      ? Math.min(100, Math.round((used / limit) * 100))
      : null;
  const consumed = value ? rate(value.used, value.window) : null;
  const cache = value ? rate(value.cached, value.input) : null;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span>
        {ko ? "남은 컨텍스트 " : "Context remaining "}
        {consumed === null ? (ko ? "미확인" : "unavailable") : `${100 - consumed}%`}
      </span>
      <span>
        {ko ? "캐시 적중률 " : "Cache hit rate "}
        {cache === null ? (ko ? "미확인" : "unavailable") : `${cache}%`}
      </span>
      {value?.used != null && (
        <span>
          {value.used.toLocaleString()} {ko ? "토큰 · 마지막 요청" : "tokens · last request"}
        </span>
      )}
    </div>
  );
}
export function LiveReply({ id, language }: { id: string; language: Language }) {
  const [reply, setReply] = useState<{ request: string; text: string } | null>(null);
  useEffect(() => {
    const internals = (window as Window & { __TAURI_INTERNALS__?: { transformCallback?: unknown } })
      .__TAURI_INTERNALS__;
    if (typeof internals?.transformCallback !== "function") return;
    let active = true;
    const stop = listen<Reply>("t2e:reply", ({ payload }) => {
      if (!active || payload.thread !== id) return;
      setReply((previous) => {
        if (payload.done) return previous?.request === payload.request ? null : previous;
        const prefix = previous?.request === payload.request && !payload.reset ? previous.text : "";
        return { request: payload.request, text: prefix + payload.text };
      });
    }).catch(() => null);
    return () => {
      active = false;
      void stop.then((unlisten) => unlisten?.()).catch(() => {});
    };
  }, [id]);
  return reply ? (
    <div aria-live="polite" aria-label={language === "ko" ? "작성 중인 응답" : "Incoming response"}>
      <p className="whitespace-pre-wrap text-sm leading-relaxed">{reply.text}</p>
    </div>
  ) : null;
}
