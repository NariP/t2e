import type { Text } from "../../lib/translation.ts";
import type { Preferences } from "./preferences.ts";

export const DEFAULT_TIER_PRESET = "default";
const LEGACY_DEFAULT_NAME = "기본";
const NAME_LIMIT = 40;

export class TierPresetError extends Error {
  readonly code: "missing" | "duplicate" | "invalidName" | "renameDefault" | "removeDefault";
  readonly limit = NAME_LIMIT;

  constructor(code: TierPresetError["code"]) {
    super(code);
    this.code = code;
  }
}

export type Grades = Pick<Preferences, "tiers" | "tierRunners">;
export interface TierPreset extends Grades {
  id: string;
  name: string;
}
export interface TierPresetList {
  presets: { id: string; name: string }[];
  bots: Record<string, string>;
}

export const presetName = (t: Text, item: { id: string; name: string }) =>
  item.id === DEFAULT_TIER_PRESET ? t("Default", "기본") : item.name;

const saved = (p: Preferences) => p.tierPresets ?? [];
const known = (p: Preferences, id: string) =>
  id === DEFAULT_TIER_PRESET || saved(p).some((preset) => preset.id === id);
const copy = (grades: Grades): Grades =>
  structuredClone({
    tiers: grades.tiers,
    tierRunners: grades.tierRunners ?? {},
  });

export function gradesOf(p: Preferences, preset?: string): Grades {
  const found = saved(p).find((item) => item.id === preset);
  return { tiers: (found ?? p).tiers, tierRunners: (found ?? p).tierRunners ?? {} };
}

export function presetOfBot(p: Preferences, bot: string) {
  const id = p.botTierPresets?.[bot];
  return id && saved(p).some((preset) => preset.id === id) ? id : DEFAULT_TIER_PRESET;
}

export function listTierPresets(p: Preferences): TierPresetList {
  const bots = Object.keys(p.botTierPresets ?? {})
    .map((bot) => [bot, presetOfBot(p, bot)])
    .filter(([, preset]) => preset !== DEFAULT_TIER_PRESET);
  return {
    presets: [
      { id: DEFAULT_TIER_PRESET, name: "Default" },
      ...saved(p).map(({ id, name }) => ({ id, name })),
    ],
    bots: Object.fromEntries(bots),
  };
}

export function withGrades(
  p: Preferences,
  preset: string | undefined,
  change: (grades: Grades) => Grades,
): Preferences {
  if (!preset || preset === DEFAULT_TIER_PRESET) return { ...p, ...change(gradesOf(p)) };
  if (!known(p, preset)) throw new TierPresetError("missing");
  return {
    ...p,
    tierPresets: saved(p).map((item) =>
      item.id === preset ? { ...item, ...change(gradesOf(p, preset)) } : item,
    ),
  };
}

function freeName(p: Preferences, raw: string, except?: string) {
  const name = raw.trim();
  const taken = listTierPresets(p).presets.some(
    (preset) => preset.id !== except && preset.name.toLowerCase() === name.toLowerCase(),
  );
  if (!name || name.length > NAME_LIMIT || name === LEGACY_DEFAULT_NAME || taken)
    throw new TierPresetError("invalidName");
  return name;
}

export function addTierPreset(p: Preferences, id: string, name: string, from?: string) {
  if (known(p, id)) throw new TierPresetError("duplicate");
  const preset: TierPreset = { id, name: freeName(p, name), ...copy(gradesOf(p, from)) };
  return { ...p, tierPresets: [...saved(p), preset] };
}

export function renameTierPreset(p: Preferences, id: string, name: string): Preferences {
  if (id === DEFAULT_TIER_PRESET) throw new TierPresetError("renameDefault");
  if (!known(p, id)) throw new TierPresetError("missing");
  const next = freeName(p, name, id);
  return {
    ...p,
    tierPresets: saved(p).map((item) => (item.id === id ? { ...item, name: next } : item)),
  };
}

export function assignTierPreset(p: Preferences, bots: string[], preset: string): Preferences {
  if (!known(p, preset)) throw new TierPresetError("missing");
  const assigned = { ...p.botTierPresets };
  for (const bot of bots) {
    if (preset === DEFAULT_TIER_PRESET) delete assigned[bot];
    else assigned[bot] = preset;
  }
  return { ...p, botTierPresets: assigned };
}

export function removeTierPreset(p: Preferences, id: string): Preferences {
  if (id === DEFAULT_TIER_PRESET) throw new TierPresetError("removeDefault");
  const kept = Object.entries(p.botTierPresets ?? {}).filter(([, preset]) => preset !== id);
  return {
    ...p,
    tierPresets: saved(p).filter((item) => item.id !== id),
    botTierPresets: Object.fromEntries(kept),
  };
}
