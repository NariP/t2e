import { attempt } from "@/lib/attempt";
import { PROVIDERS } from "@/lib/providers";
import { useEffect, useEffectEvent, useRef } from "react";
import { signals } from "./signals";
import { readStored, writeStored } from "./stored";
import { useWindowEvent } from "./use-event";
import { call, nativeWorkspace, remoteWorkspace } from "./workspace";
export type Preference = { key: string; label: string; value: string };
const keys: Record<string, string> = {
  "my-agent.theme": "테마",
  "my-agent.sidebar-collapsed": "사이드바 접기",
  "my-agent.model.claude": "Claude 기본 모델",
  "my-agent.effort.claude": "Claude 기본 에포트",
  "my-agent.model.codex": "Codex 기본 모델",
  "my-agent.effort.codex": "Codex 기본 에포트",
  "t2e.review.first": "첫 리뷰 실행기",
  "t2e.review.second": "교차 검증 실행기",
  "t2e.run-records.days": "실행 기록 보관 일수",
};
export function applyPreferences(items: Preference[]) {
  for (const item of items) {
    if (!(item.key in keys)) throw new Error("지원하지 않는 설정입니다.");
    if (item.key === "my-agent.theme" && !["light", "dark"].includes(item.value))
      throw new Error("테마를 확인하세요.");
    if (item.key === "my-agent.sidebar-collapsed" && !["true", "false"].includes(item.value))
      throw new Error("사이드바 값을 확인하세요.");
    if (
      item.key.startsWith("t2e.review.") &&
      !(PROVIDERS as readonly string[]).includes(item.value)
    )
      throw new Error("리뷰 실행기를 확인하세요.");
    if (
      item.key.includes(".effort.") &&
      !["", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"].includes(
        item.value,
      )
    )
      throw new Error("에포트 값을 확인하세요.");
    if (
      item.key === "t2e.run-records.days" &&
      !(/^\d{1,4}$/.test(item.value) && Number(item.value) <= 3650)
    )
      throw new Error("보관 일수를 확인하세요.");
    if (item.value.length > 160 || item.value.includes("\n"))
      throw new Error("설정값을 확인하세요.");
  }
  for (const item of items) writeStored(item.key, item.value);
  signals.settingsChange.send();
}
export function settingRequest(text: string): Preference[] | null {
  const raw = text.trim();
  if (
    !/^(\/설정\s|티투이\s.*설정|다크\s*모드|라이트\s*모드|사이드바\s*(접|펼)|(?:클로드|클코|코덱스)\s*(?:기본|모델|에포트))/.test(
      raw,
    )
  )
    return null;
  const result: Preference[] = [];
  const put = (key: string, value: string) => result.push({ key, label: keys[key] ?? key, value });
  if (/다크/.test(raw)) put("my-agent.theme", "dark");
  else if (/라이트|밝게/.test(raw)) put("my-agent.theme", "light");
  if (/사이드바.*접/.test(raw)) put("my-agent.sidebar-collapsed", "true");
  if (/사이드바.*펼/.test(raw)) put("my-agent.sidebar-collapsed", "false");
  const provider = /코덱스|codex/i.test(raw)
    ? "codex"
    : /클로드|클코|claude/i.test(raw)
      ? "claude"
      : null;
  if (provider) {
    if (provider === "claude" && /오푸스|opus/i.test(raw))
      put(`my-agent.model.${provider}`, "opus");
    else if (provider === "codex" && /아스트라|astra/i.test(raw))
      put(`my-agent.model.${provider}`, "gpt-6-astra");
    else {
      const m = raw.match(/(?:모델\s*[:=]?\s*)([a-z][a-z0-9.-]+)/i);
      if (m?.[1]) put(`my-agent.model.${provider}`, m[1]);
    }
    const effort = raw.match(/\b(none|minimal|low|medium|high|xhigh|max|ultra)\b/i);
    if (effort?.[1]) put(`my-agent.effort.${provider}`, effort[1].toLowerCase());
    if (/에포트.*자동/.test(raw)) put(`my-agent.effort.${provider}`, "");
  }
  const review = raw.match(/리뷰.*(코덱스|클로드).*?(코덱스|클로드)/);
  if (review) {
    put("t2e.review.first", review[1] === "코덱스" ? "codex" : "claude");
    put("t2e.review.second", review[2] === "코덱스" ? "codex" : "claude");
  }
  return result;
}

export function usePersistentPreferences() {
  const on = nativeWorkspace && !remoteWorkspace;
  const alive = useRef(false);
  const loading = useRef(true);
  const save = () => {
    if (loading.current) return;
    const items = Object.keys(keys).flatMap((key) => {
      const value = readStored(key);
      return value === null ? [] : [{ key, value }];
    });
    void call("update_preferences", { items }).catch(console.error);
  };
  const load = async () => {
    await attempt(
      async () => {
        const map = await call<Record<string, string> | null>("read_app_data", {
          key: "preferences",
        });
        if (alive.current && map) {
          loading.current = true;
          applyPreferences(Object.entries(map).map(([key, value]) => ({ key, value, label: key })));
        }
      },
      (e) => {
        console.error(e);
      },
      () => {
        loading.current = false;
      },
    );
  };
  const start = useEffectEvent(load);
  useEffect(() => {
    if (!on) return;
    alive.current = true;
    void start();
    return () => {
      alive.current = false;
    };
  }, [on]);
  signals.settingsChange.useOn(save, on);
  useWindowEvent("focus", () => void load(), { on });
}
