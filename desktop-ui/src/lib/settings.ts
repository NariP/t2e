import type { Text } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { PROVIDERS, providerName } from "@/lib/providers";
import { useEffect, useEffectEvent, useRef } from "react";
import { readProfileSection } from "../features/bridge/profile";
import { rememberGuideRunner } from "./default-runner.ts";
import { optionalRead } from "./error-text.ts";
import { applyProfileLanguage } from "./profile-language";
import { type Key, terms } from "./recognition.ts";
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
  ...PROVIDERS.flatMap((id) => [`my-agent.model.${id}`, `my-agent.effort.${id}`]),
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
    ...Object.fromEntries(
      PROVIDERS.flatMap((id) => {
        const runner = providerName(id);
        return [
          [`my-agent.model.${id}`, t("{runner} default model", "{runner} 기본 모델", { runner })],
          [
            `my-agent.effort.${id}`,
            t("{runner} default effort", "{runner} 기본 에포트", { runner }),
          ],
        ];
      }),
    ),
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
const settings = terms("settings_command");
function sentences(language: "en" | "ko") {
  const word = (key: Key) => terms(key, language);
  return {
    theme: String.raw`(?:${word("dark")}|${word("light")})\s*${word("mode")}`,
    sidebar: String.raw`${word("sidebar")}\s*(?:${word("collapse")}|${word("expand")})`,
    runner: String.raw`(?:${word("claude")}|${word("claude_short")}|${word("codex")})\s*(?:${word("provider_default")}|${word("model")}|${word("effort")})`,
  };
}
const korean = sentences("ko");
const english = sentences("en");
const settingStart = new RegExp(
  String.raw`^(?:/${settings}\s|${terms("app_name")}\s.*${settings}|${korean.theme}|${korean.sidebar}|${korean.runner})`,
  "iu",
);
const wholeEnglishSetting = new RegExp(
  String.raw`^(?:${english.theme}|${english.sidebar}|${english.runner}(?:[\s:=]+[\w.-]+)?)[.!]?$`,
  "iu",
);
const codexName = new RegExp(terms("codex"), "iu");
const claudeAlias = new RegExp(terms("claude_short"), "iu");
const claudeName = new RegExp(terms("claude"), "iu");
const darkTheme = new RegExp(terms("dark"), "iu");
const lightTheme = new RegExp(String.raw`${terms("light")}|${terms("brighter")}`, "iu");
const collapseSidebar = new RegExp(String.raw`${terms("sidebar")}.*${terms("collapse")}`, "iu");
const expandSidebar = new RegExp(String.raw`${terms("sidebar")}.*${terms("expand")}`, "iu");
const opusName = new RegExp(terms("opus"), "iu");
const modelAlias = new RegExp(terms("model_alias"), "iu");
const specificModel = new RegExp(String.raw`${terms("model")}\s*[:=]?\s*([a-z][a-z0-9.-]+)`, "iu");
const automaticEffort = new RegExp(String.raw`${terms("effort")}.*${terms("automatic")}`, "iu");
const reviewer = `(${terms("codex")}|${terms("claude")})`;
const reviewOrder = new RegExp(`${terms("review")}.*${reviewer}.*?${reviewer}`, "iu");

function requestedProvider(raw: string) {
  if (codexName.test(raw)) return "codex";
  if (claudeName.test(raw) || claudeAlias.test(raw)) return "claude";
  return null;
}

export function settingRequest(text: string): Preference[] | null {
  const raw = text.trim();
  if (!settingStart.test(raw) && !wholeEnglishSetting.test(raw)) return null;
  const result: Preference[] = [];
  const put = (key: string, value: string) => result.push({ key, value });
  if (darkTheme.test(raw)) put("my-agent.theme", "dark");
  else if (lightTheme.test(raw)) put("my-agent.theme", "light");
  if (collapseSidebar.test(raw)) put("my-agent.sidebar-collapsed", "true");
  if (expandSidebar.test(raw)) put("my-agent.sidebar-collapsed", "false");
  const provider = requestedProvider(raw);
  if (provider) {
    if (provider === "claude" && opusName.test(raw)) put(`my-agent.model.${provider}`, "opus");
    else if (provider === "codex" && modelAlias.test(raw))
      put(`my-agent.model.${provider}`, "gpt-6-astra");
    else {
      const m = raw.match(specificModel);
      if (m?.[1]) put(`my-agent.model.${provider}`, m[1]);
    }
    const effort = raw.match(/\b(none|minimal|low|medium|high|xhigh|max|ultra)\b/i);
    if (effort?.[1]) put(`my-agent.effort.${provider}`, effort[1].toLowerCase());
    if (automaticEffort.test(raw)) put(`my-agent.effort.${provider}`, "");
  }
  const review = raw.match(reviewOrder);
  if (review) {
    put("t2e.review.first", codexName.test(review[1] ?? "") ? "codex" : "claude");
    put("t2e.review.second", codexName.test(review[2] ?? "") ? "codex" : "claude");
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
  signals.language.useOn((language) => void applyProfileLanguage({ language }));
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
    readProfileSection<{ language?: string; languagePack?: string; runner?: string }>("onboarding"),
    readProfileSection<{ enabled?: boolean }>("desktop-pet"),
  ]);
  rememberGuideRunner(guide?.runner ?? null);
  if (guide?.languagePack) await applyProfileLanguage(guide);
  else if (guide?.language === "en" || guide?.language === "ko") {
    await applyProfileLanguage(guide);
    signals.language.send(guide.language);
  }
  const wanted = pet?.enabled === true;
  if (shown && shown.enabled !== wanted) {
    await call("desktop_pet_set", { enabled: wanted });
  }
  signals.profileSync.send();
}
