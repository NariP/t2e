import { terms } from "../../lib/recognition.ts";
import type { Text } from "../../lib/translation.ts";
import { type RunnerId, runnerChoices } from "../onboarding/model.ts";
import { isDefaultReviewer, providerById } from "../onboarding/runner-definitions.ts";
import {
  type Preferences,
  type Tier,
  effortChoices,
  setTier,
  setTierRunner,
  tierNames,
} from "./preferences.ts";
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
const enabled = new RegExp(String.raw`^${terms("enabled")}$`, "iu");
const disabled = new RegExp(String.raw`^${terms("disabled")}$`, "iu");
const defaults = new RegExp(String.raw`^${terms("defaults")}$`, "iu");

export function truth(t: Text, raw: string) {
  if (enabled.test(raw)) return true;
  if (disabled.test(raw)) return false;
  throw Error(t("Choose true or false.", "Choose true or false (켜기 / 끄기)."));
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
  return providerById[reviewer].reviewer;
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
  if (preferred) return s.tierRunners?.[preferred] ?? "unset";
  const { runner, tier, field } = slot(key);
  if (tier) return s.tiers[tier]?.[runner]?.[field] || "default";
  const values = field === "model" ? s.models : s.efforts;
  return values[runner] || "default";
}
export function setPreferenceValue(t: Text, s: Preferences, key: string, raw: string): Preferences {
  if (!preferenceNames().includes(key)) throw Error("Unknown preference.");
  if (key in booleans) return { ...s, [booleans[key as keyof typeof booleans]]: truth(t, raw) };
  switch (key) {
    case "privacy.enabled":
      return { ...s, privacy: { ...s.privacy, enabled: truth(t, raw) } };
    case "ui.theme":
      if (raw === "system" || raw === "light" || raw === "dark") return { ...s, theme: raw };
      throw Error("Choose system, light or dark.");
    case "history.days":
      if (/^\d{1,4}$/u.test(raw) && Number(raw) <= 3650)
        return { ...s, runHistoryDays: Number(raw) };
      throw Error("Choose 0–3650 days.");
    case "review.first":
    case "review.second":
      if (isDefaultReviewer(raw))
        return {
          ...s,
          firstReviewer: key === "review.first" ? raw : otherReviewer(raw),
        };
      throw Error("Choose claude or codex.");
  }
  const preferred = preferredTier(key);
  if (preferred) {
    if (raw === "unset") return setTierRunner(s, preferred, "");
    const choice = runnerChoices.find((r) => r.id === raw);
    if (!choice) throw Error("Choose claude, codex or gemini.");
    return setTierRunner(s, preferred, choice.id);
  }
  const { runner, tier, field } = slot(key);
  const value = defaults.test(raw) ? "" : raw;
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
