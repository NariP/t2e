import { type RunnerId, runnerChoices } from "../onboarding/model.ts";
import {
  type Preferences,
  type Tier,
  effortChoices,
  setTier,
  setTierRunner,
  tierNames,
} from "./preferences.ts";
const aliases: Record<string, string> = {
  테마: "ui.theme",
  사이드바: "sidebar.collapsed",
  "봇 움직임": "bot.motion",
  "기록 보관 일수": "history.days",
  "첫 리뷰 실행기": "review.first",
  "교차 리뷰 실행기": "review.second",
  디버그: "debug.stalls",
  가리기: "privacy.enabled",
  언어: "language",
  "펫 창": "addon.pet.window",
  "원격 자동 시작": "remote.restore",
  "작업 중 잠자기 방지": "sleep.during-work",
  "잠자기 방지 시간": "sleep.window",
  "멈춤 경고": "jobs.stall-minutes",
};
export function parseSettingCommand(message: string): { key: string; value?: string } | null {
  if (message.trim() === "/settings") return null;
  const raw = message.trim().replace(/^\//, "");
  if (/^(?:settings(?: list)?|설정(?: 목록)?)$/iu.test(raw)) return { key: "*" };
  const m = /^(?:settings (get|set)|설정 (조회|변경))\s+(.+)$/iu.exec(raw);
  if (!m?.[3]) return null;
  const parts = m[3].trim();
  const key =
    Object.keys(aliases)
      .sort((a, b) => b.length - a.length)
      .find((k) => parts === k || parts.startsWith(`${k} `)) ??
    parts.split(/\s/u)[0] ??
    "";
  const value = parts.slice(key.length).trim();
  const target = aliases[key] ?? key.toLowerCase();
  if (/^(?:set|변경)$/iu.test(m[1] ?? m[2] ?? "")) return { key: target, value };
  return value ? { key: parts.toLowerCase() } : { key: target };
}
const basic = [
  "ui.theme",
  "sidebar.collapsed",
  "bot.motion",
  "history.days",
  "review.first",
  "review.second",
  "debug.stalls",
  "privacy.enabled",
];
const preferredKey = /^tier\.([a-z]+)\.preferred$/u;
const preferredTier = (key: string) => {
  const tier = preferredKey.exec(key)?.[1];
  return tierNames.find((name) => name === tier) ?? null;
};
export function preferenceNames() {
  return [
    ...basic,
    ...tierNames.map((t) => `tier.${t}.preferred`),
    ...runnerChoices.flatMap((r) => [
      `model.${r.id}`,
      `effort.${r.id}`,
      ...tierNames.flatMap((t) => [`tier.${t}.${r.id}.model`, `tier.${t}.${r.id}.effort`]),
    ]),
  ];
}
export function truth(raw: string) {
  if (/^(true|on|yes|켜기|켜|켬)$/iu.test(raw)) return true;
  if (/^(false|off|no|끄기|꺼|끔)$/iu.test(raw)) return false;
  throw Error("Choose true or false (켜기 / 끄기).");
}
const booleans = {
  "sidebar.collapsed": "sidebarCollapsed",
  "bot.motion": "botMotion",
  "debug.stalls": "debug",
} as const;
function slot(key: string) {
  const [prefix, a, b, c] = key.split(".");
  if (prefix === "tier")
    return { runner: b as RunnerId, tier: a as Tier, field: c as "effort" | "model" };
  return { runner: a as RunnerId, tier: null, field: prefix as "effort" | "model" };
}
function otherReviewer(reviewer: Preferences["firstReviewer"]) {
  return reviewer === "codex" ? "claude" : "codex";
}

export function preferenceValue(s: Preferences, key: string): string {
  if (!preferenceNames().includes(key)) throw Error("Unknown preference.");
  if (key in booleans) return String(s[booleans[key as keyof typeof booleans]]);
  switch (key) {
    case "ui.theme":
      return s.theme;
    case "history.days":
      return String(s.runHistoryDays);
    case "privacy.enabled":
      return String(s.privacy.enabled);
    case "review.first":
      return s.firstReviewer;
    case "review.second":
      return otherReviewer(s.firstReviewer);
  }
  const preferred = preferredTier(key);
  if (preferred) return s.tierRunners?.[preferred] ?? runnerChoices[0].id;
  const { runner, tier, field } = slot(key);
  if (tier) return s.tiers[tier]?.[runner]?.[field] || "default";
  const values = field === "model" ? s.models : s.efforts;
  return values[runner] || "default";
}
export function setPreferenceValue(s: Preferences, key: string, raw: string): Preferences {
  if (!preferenceNames().includes(key)) throw Error("Unknown preference.");
  if (key in booleans) return { ...s, [booleans[key as keyof typeof booleans]]: truth(raw) };
  switch (key) {
    case "privacy.enabled":
      return { ...s, privacy: { ...s.privacy, enabled: truth(raw) } };
    case "ui.theme":
      if (raw === "system" || raw === "light" || raw === "dark") return { ...s, theme: raw };
      throw Error("Choose system, light or dark.");
    case "history.days":
      if (/^\d{1,4}$/u.test(raw) && Number(raw) <= 3650)
        return { ...s, runHistoryDays: Number(raw) };
      throw Error("Choose 0–3650 days.");
    case "review.first":
    case "review.second":
      if (raw === "claude" || raw === "codex")
        return {
          ...s,
          firstReviewer: key === "review.first" ? raw : otherReviewer(raw),
        };
      throw Error("Choose claude or codex.");
  }
  const preferred = preferredTier(key);
  if (preferred) {
    const choice = runnerChoices.find((r) => r.id === raw);
    if (!choice) throw Error("Choose claude, codex or gemini.");
    return setTierRunner(s, preferred, choice.id);
  }
  const { runner, tier, field } = slot(key);
  const value = /^(?:default|자동|기본값)$/iu.test(raw) ? "" : raw;
  if (field === "effort" && !effortChoices.some((e) => e === value)) throw Error("Unknown effort.");
  if (field === "model" && value && !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u.test(value))
    throw Error("Invalid model identifier.");
  if (tier)
    return setTier(s, tier, runner, {
      model: "",
      effort: "",
      ...s.tiers[tier]?.[runner],
      [field]: value,
    });
  if (field === "model") return { ...s, models: { ...s.models, [runner]: value } };
  return { ...s, efforts: { ...s.efforts, [runner]: value } };
}
