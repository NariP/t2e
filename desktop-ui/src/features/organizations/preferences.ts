import type { RunnerId } from "../onboarding/model.ts";
import { PROVIDERS, defaultReviewer, isDefaultReviewer } from "../onboarding/runner-definitions.ts";
import type { Directory } from "./policy.ts";
import type { Grades, TierPreset } from "./tier-presets.ts";

export const effortChoices = [
  "",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
] as const;
export type Theme = "system" | "light" | "dark";
export interface Privacy {
  enabled: boolean;
  organizations: string[];
  bots: string[];
  shared?: boolean;
}
export const tierNames = ["lead", "design", "review", "build", "light", "polish"] as const;
export type Tier = (typeof tierNames)[number];
export interface TierChoice {
  model: string;
  effort: string;
  fallback?: string;
}
export interface Preferences {
  tierRunners?: Partial<Record<Tier, RunnerId>>;
  tiers: Partial<Record<Tier, Partial<Record<RunnerId, TierChoice>>>>;
  tierPresets?: TierPreset[];
  botTierPresets?: Record<string, string>;
  theme: Theme;
  botMotion: boolean;
  runHistoryDays: number;
  firstReviewer: RunnerId;
  sidebarCollapsed: boolean;
  models: Record<RunnerId, string>;
  efforts: Record<RunnerId, string>;
  debug: boolean;
  privacy: Privacy;
}
function emptySettings() {
  return Object.fromEntries(PROVIDERS.map((id) => [id, ""])) as Record<RunnerId, string>;
}
export function defaults(): Preferences {
  return {
    theme: "system",
    botMotion: true,
    runHistoryDays: 30,
    firstReviewer: defaultReviewer,
    tiers: {},
    tierRunners: {},
    sidebarCollapsed: false,
    models: emptySettings(),
    efforts: emptySettings(),
    debug: false,
    privacy: { enabled: false, organizations: [], bots: [] },
  };
}
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object";
const list = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
function hiddenIds(v: unknown) {
  if (typeof v === "string") return [v];
  return Array.isArray(v) ? v.filter((x) => typeof x === "string") : v;
}
function validGrades(runners: unknown, tiers: unknown, keys: string[]) {
  return (
    record(runners) &&
    !Array.isArray(runners) &&
    Object.entries(runners).every(
      ([tier, runner]) =>
        tierNames.some((t) => t === tier) && typeof runner === "string" && keys.includes(runner),
    ) &&
    record(tiers) &&
    Object.entries(tiers).every(
      ([name, row]) =>
        tierNames.some((t) => t === name) &&
        record(row) &&
        Object.entries(row).every(
          ([id, cell]) =>
            keys.includes(id) &&
            record(cell) &&
            typeof cell.model === "string" &&
            typeof cell.effort === "string" &&
            (cell.fallback === undefined || typeof cell.fallback === "string"),
        ),
    )
  );
}
export function readPreferences(input: unknown): Preferences {
  const initial = defaults();
  if (input === null) return initial;
  if (!record(input)) throw Error("Invalid preferences.");
  const keys = Object.keys(initial.models);
  const defined = { ...initial, ...input };
  if (record(defined.privacy))
    defined.privacy = {
      ...defined.privacy,
      organizations: hiddenIds(defined.privacy.organizations) as string[],
      bots: hiddenIds(defined.privacy.bots) as string[],
    };
  const p = defined.privacy;
  const presets: unknown = defined.tierPresets ?? [];
  const assigned: unknown = defined.botTierPresets ?? {};
  const hasGrades =
    validGrades(defined.tierRunners, defined.tiers, keys) &&
    Array.isArray(presets) &&
    presets.every(
      (preset) =>
        record(preset) &&
        typeof preset.id === "string" &&
        typeof preset.name === "string" &&
        validGrades(preset.tierRunners ?? {}, preset.tiers, keys),
    ) &&
    record(assigned) &&
    !Array.isArray(assigned) &&
    Object.values(assigned).every((id) => typeof id === "string");
  if (!hasGrades) throw Error("Invalid preference model grades.");
  if (
    !["system", "light", "dark"].includes(defined.theme) ||
    typeof defined.sidebarCollapsed !== "boolean" ||
    typeof defined.debug !== "boolean" ||
    typeof defined.botMotion !== "boolean" ||
    !Number.isInteger(defined.runHistoryDays) ||
    defined.runHistoryDays < 0 ||
    defined.runHistoryDays > 3650 ||
    !record(defined.efforts) ||
    !keys.every((key) =>
      effortChoices.some((e) => e === (defined.efforts as Record<string, unknown>)[key]),
    ) ||
    !isDefaultReviewer(defined.firstReviewer) ||
    !record(defined.models) ||
    !keys.every((k) => typeof (defined.models as Record<string, unknown>)[k] === "string") ||
    !record(p) ||
    typeof p.enabled !== "boolean" ||
    !list(p.organizations) ||
    !list(p.bots) ||
    (p.shared !== undefined && typeof p.shared !== "boolean")
  )
    throw Error("Invalid preferences.");
  return defined;
}
export function visibleDirectory(s: Directory, p: Privacy): Directory {
  if (!p.enabled || !p.organizations.length) return s;
  const show = (id: string) => !p.organizations.includes(id);
  const accounts = s.accounts
    .filter((a) => show(a.owner))
    .map((a) => ({ ...a, scope: a.scope.filter(show) }));
  const idVisible = (id: string) => accounts.some((a) => a.id === id);
  return {
    ...s,
    current: s.current && show(s.current) ? s.current : null,
    organizations: s.organizations.filter((o) => show(o.id)),
    accounts,
    defaults: s.defaults.filter((d) => show(d.org) && idVisible(d.account)),
    git: s.git && {
      profiles: s.git.profiles.filter((item) => show(item.org)),
      bindings: s.git.bindings.filter((b) => show(b.org)),
    },
    connectorBindings: s.connectorBindings?.filter((b) => show(b.org)),
  };
}

export function setTierRunner<T extends Grades>(s: T, tier: Tier, runner: RunnerId | ""): T {
  const tierRunners = { ...s.tierRunners };
  if (runner === "") delete tierRunners[tier];
  else tierRunners[tier] = runner;
  return { ...s, tierRunners };
}

export function setTier<T extends Grades>(
  s: T,
  tier: Tier,
  runner: RunnerId,
  choice: TierChoice,
): T {
  return {
    ...s,
    tiers: {
      ...s.tiers,
      [tier]: {
        ...s.tiers[tier],
        [runner]: {
          model: choice.model.trim(),
          effort: choice.effort.trim(),
          ...(choice.fallback === undefined ? {} : { fallback: choice.fallback.trim() }),
        },
      },
    },
  };
}
