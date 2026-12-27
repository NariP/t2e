import type { Text } from "@/features/organizations/language";
import { TIER_KEYS, type TierTable, modelLabel } from "./model-tiers";
import { PROVIDERS } from "./providers";
import tierDefaults from "./tier-defaults.json";
import type { ModelChoice } from "./workspace";

export const CLAUDE_EFFORTS = ["", "low", "medium", "high", "xhigh", "max"];
export const CODEX_EFFORTS = ["low", "medium", "high", "xhigh"];
export const effortOptions = (list: string[], t: Text) =>
  list.map((v) => ({ value: v, label: v || t("Default", "기본") }));
export function families(models: ModelChoice[] | null, t: Text) {
  const seen = new Set<string>(["opus", "sonnet", "haiku"]);
  for (const m of models ?? []) {
    const f = /^claude-([a-z]+)-/.exec(m.id)?.[1];
    if (f) seen.add(f);
  }
  return [...seen].map((f) => ({ value: f, label: modelLabel(f, t) }));
}

export const defaultTiers = Object.fromEntries(
  TIER_KEYS.map((key) => [key, { preferred: PROVIDERS[0], ...tierDefaults[key] }]),
) as TierTable;
export const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const canonical = (value: unknown) =>
  JSON.stringify(value, (_, item) =>
    item && typeof item === "object"
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
