import type { Text } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { PROVIDERS } from "@/lib/providers";
import { useEffect, useEffectEvent, useRef } from "react";
import { readProfileSection } from "../features/bridge/profile";
import { optionalRead, setDisplayLanguage } from "./error-text.ts";
import { signals } from "./signals";
import { readStored, watchStored, writeStored } from "./stored";
import { currentText } from "./translation.ts";
import { useWindowEvent } from "./use-event";
import { type Workspace, call, nativeWorkspace, remoteWorkspace } from "./workspace";
import { workspaceStore } from "./workspace-store";
export type Preference = { key: string; value: string };
const keys = [
  "my-agent.theme",
  "my-agent.sidebar-collapsed",
  "my-agent.model.claude",
  "my-agent.effort.claude",
  "my-agent.model.codex",
  "my-agent.effort.codex",
  "my-agent.model.gemini",
  "my-agent.effort.gemini",
  "t2e.review.first",
  "t2e.review.second",
  "t2e.run-records.days",
  "t2e.bot-motion",
  "t2e.debug",
  "t2e.hide",
];
function labels(t: Text): Record<string, string> {
  return {
    "my-agent.theme": t("Theme", "테마"),
    "my-agent.sidebar-collapsed": t("Collapse sidebar", "사이드바 접기"),
    "my-agent.model.claude": t("Claude default model", "Claude 기본 모델"),
    "my-agent.effort.claude": t("Claude default effort", "Claude 기본 에포트"),
    "my-agent.model.codex": t("Codex default model", "Codex 기본 모델"),
    "my-agent.effort.codex": t("Codex default effort", "Codex 기본 에포트"),
    "my-agent.model.gemini": t("Gemini default model", "Gemini 기본 모델"),
    "my-agent.effort.gemini": t("Gemini default effort", "Gemini 기본 에포트"),
    "t2e.review.first": t("First review runner", "첫 리뷰 실행기"),
    "t2e.review.second": t("Cross-check runner", "교차 검증 실행기"),
    "t2e.run-records.days": t("Days to keep run records", "실행 기록 보관 일수"),
    "t2e.bot-motion": t("Bot motion", "봇 움직임"),
    "t2e.debug": t("Debug", "디버그"),
    "t2e.hide": t("Privacy mode", "가리기"),
  };
}
export const settingLabel = (t: Text, key: string) =>
  keys.includes(key) ? (labels(t)[key] ?? key) : key;
const watched = ["t2e.bot-motion", "t2e.debug", "t2e.hide"];
export function applyPreferences(items: Preference[]) {
  const t = currentText();
  for (const item of items) {
    if (!keys.includes(item.key))
      throw new Error(t("This setting isn't supported.", "지원하지 않는 설정입니다."));
    if (item.key === "my-agent.theme" && !["light", "dark"].includes(item.value))
      throw new Error(t("Check the theme.", "테마를 확인하세요."));
    if (item.key === "my-agent.sidebar-collapsed" && !["true", "false"].includes(item.value))
      throw new Error(t("Check the sidebar value.", "사이드바 값을 확인하세요."));
    if (
      item.key.startsWith("t2e.review.") &&
      !(PROVIDERS as readonly string[]).includes(item.value)
    )
      throw new Error(t("Check the review runner.", "리뷰 실행기를 확인하세요."));
    if (
      item.key.includes(".effort.") &&
      !["", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"].includes(
        item.value,
      )
    )
      throw new Error(t("Check the effort value.", "에포트 값을 확인하세요."));
    if (
      item.key === "t2e.run-records.days" &&
      !(/^\d{1,4}$/.test(item.value) && Number(item.value) <= 3650)
    )
      throw new Error(t("Check the number of days to keep.", "보관 일수를 확인하세요."));
    if (item.key === "t2e.bot-motion" && !["on", "off"].includes(item.value))
      throw new Error(t("Check the bot motion value.", "봇 움직임 값을 확인하세요."));
    if (item.key === "t2e.debug" && !["1", ""].includes(item.value))
      throw new Error(t("Check the debug value.", "디버그 값을 확인하세요."));
    if (item.key === "t2e.hide") {
      if (item.value.length > 20000 || !readHide(item.value))
        throw new Error(t("Check the privacy mode value.", "가리기 값을 확인하세요."));
      continue;
    }
    if (item.value.length > 160 || item.value.includes("\n"))
      throw new Error(t("Check the setting value.", "설정값을 확인하세요."));
  }
  for (const item of items) writeStored(item.key, item.value);
  signals.settingsChange.send();
}
function readHide(text: string) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value);
  } catch {
    return false;
  }
}
function requestedProvider(raw: string) {
  if (/코덱스|codex/i.test(raw)) return "codex";
  if (/클로드|클코|claude/i.test(raw)) return "claude";
  return null;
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
  const put = (key: string, value: string) => result.push({ key, value });
  if (/다크/.test(raw)) put("my-agent.theme", "dark");
  else if (/라이트|밝게/.test(raw)) put("my-agent.theme", "light");
  if (/사이드바.*접/.test(raw)) put("my-agent.sidebar-collapsed", "true");
  if (/사이드바.*펼/.test(raw)) put("my-agent.sidebar-collapsed", "false");
  const provider = requestedProvider(raw);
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
  const applying = useRef(false);
  const pending = useRef(false);
  const edits = useRef(0);
  const persist = () => {
    const items = keys.flatMap((key) => {
      const value = readStored(key);
      return value === null ? [] : [{ key, value }];
    });
    void call("update_preferences", { items }).catch(console.error);
  };
  const save = () => {
    if (loading.current) return;
    edits.current++;
    persist();
  };
  const load = async () => {
    await attempt(
      async () => {
        const seen = edits.current;
        const map = await call("read_app_data", {
          key: "preferences",
        });
        if (alive.current && map && edits.current === seen) {
          loading.current = true;
          const values = Object.fromEntries(
            Object.entries(map).flatMap(([key, value]) =>
              typeof value === "string" ? [[key, value]] : [],
            ),
          );
          applyStored(applying, values);
        }
        if (alive.current) await followProfile();
      },
      (e) => {
        console.error(e);
      },
      () => {
        loading.current = false;
        if (pending.current) {
          pending.current = false;
          save();
        }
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
  signals.language.useOn(setDisplayLanguage);
  useWindowEvent("focus", () => void load(), { on });
  const changed = useEffectEvent(() => {
    if (applying.current) return;
    if (!loading.current) return save();
    edits.current++;
    pending.current = true;
  });
  const finished = useEffectEvent(() => void load());
  useEffect(() => {
    if (!on) return;
    const stops = watched.map((key) => watchStored(key, changed));
    let settled = settledKey(workspaceStore.getState().data);
    stops.push(
      workspaceStore.subscribe((state) => {
        const next = settledKey(state.data);
        if (next === settled) return;
        settled = next;
        finished();
      }),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [on]);
}
function settledKey(data: Workspace) {
  return data.sessions
    .filter((s) => !["running", "queued", "waiting"].includes(s.status))
    .map((s) => `${s.id}\u0001${s.runId ?? ""}\u0001${s.updatedAt}`)
    .join("\0");
}
function applyStored(applying: { current: boolean }, map: Record<string, string>) {
  applying.current = true;
  try {
    applyPreferences(Object.entries(map).map(([key, value]) => ({ key, value, label: key })));
  } finally {
    applying.current = false;
  }
}
async function followProfile() {
  const shown = await optionalRead(call("desktop_pet_state"), null);
  const [guide, pet] = await Promise.all([
    readProfileSection<{ language?: string }>("onboarding"),
    readProfileSection<{ enabled?: boolean }>("desktop-pet"),
  ]);
  if (guide?.language === "en" || guide?.language === "ko") {
    setDisplayLanguage(guide.language);
    signals.language.send(guide.language);
  }
  const wanted = pet?.enabled === true;
  if (shown && shown.enabled !== wanted) {
    await call("desktop_pet_set", { enabled: wanted });
  }
  signals.profileSync.send();
}
