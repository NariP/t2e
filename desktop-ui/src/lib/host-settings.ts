import {
  type Preferences,
  setTier,
  setTierRunner,
  tierNames,
} from "../features/organizations/preferences";
import { loadPreferences, updatePreferences } from "../features/organizations/preferences-store";
import { preferenceValue, setPreferenceValue } from "../features/organizations/settings-catalog";
import {
  DEFAULT_TIER_PRESET,
  type Grades,
  type TierPresetList,
  addTierPreset,
  assignTierPreset,
  gradesOf,
  listTierPresets,
  presetOfBot,
  removeTierPreset,
  renameTierPreset,
  withGrades,
} from "../features/organizations/tier-presets";
import type { TierTable } from "./model-tiers";
import { PROVIDERS } from "./providers";
import tierDefaults from "./tier-defaults.json";
import { textError } from "./translation.ts";

const keys = new Map(
  Object.entries({
    "my-agent.theme": "ui.theme",
    "my-agent.sidebar-collapsed": "sidebar.collapsed",
    "t2e.review.first": "review.first",
    "t2e.review.second": "review.second",
    "t2e.run-records.days": "history.days",
    ...Object.fromEntries(
      PROVIDERS.flatMap((runner) =>
        ["model", "effort"].map((key) => [`my-agent.${key}.${runner}`, `${key}.${runner}`]),
      ),
    ),
  }),
);
type Hide = { on?: unknown; orgs?: unknown; bots?: unknown; shared?: unknown };
const ids = (value: unknown) =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
const local: Record<
  string,
  [(p: Preferences) => string, (p: Preferences, v: string) => Preferences]
> = {
  "t2e.bot-motion": [
    (p) => (p.botMotion ? "on" : "off"),
    (p, v) => ({ ...p, botMotion: v !== "off" }),
  ],
  "t2e.debug": [(p) => (p.debug ? "1" : ""), (p, v) => ({ ...p, debug: v === "1" })],
  "t2e.hide": [
    (p) =>
      JSON.stringify({
        on: p.privacy.enabled,
        orgs: p.privacy.organizations,
        bots: p.privacy.bots,
        shared: p.privacy.shared !== false,
      }),
    (p, v) => {
      const hide = JSON.parse(v) as Hide;
      return {
        ...p,
        privacy: {
          enabled: hide.on === true,
          organizations: ids(hide.orgs),
          bots: ids(hide.bots),
          shared: hide.shared !== false,
        },
      };
    },
  ],
};
function settingsMap(p: Preferences) {
  const pairs: string[][] = Object.entries(local).map(([id, [read]]) => [id, read(p)]);
  for (const [id, key] of keys) {
    const value = preferenceValue(p, key);
    if ((key === "ui.theme" && value === "system") || value === "default") continue;
    pairs.push([id, value]);
  }
  return Object.fromEntries(pairs);
}
export async function rendererSettings(items?: unknown) {
  if (items === undefined) return settingsMap(await loadPreferences());
  if (!Array.isArray(items))
    throw textError((t) => t("Check the settings list.", "설정 목록을 확인해 주세요."));
  return settingsMap(
    await updatePreferences((previous) =>
      items.reduce<Preferences>((next, row) => {
        const own = local[row.key];
        if (own && typeof row.value === "string") return own[1](next, row.value);
        const key = keys.get(row.key);
        if (!key || typeof row.value !== "string")
          throw textError((t) => t("This setting isn't supported.", "지원하지 않는 설정입니다."));
        return setPreferenceValue(next, key, row.value);
      }, previous),
    ),
  );
}
type TierScope = { preset?: unknown; bot?: unknown };
const text = (value: unknown) => (typeof value === "string" ? value : "");
function tierTable(state: Preferences, preset: string) {
  const grades = gradesOf(state, preset);
  return Object.fromEntries(
    tierNames.map((tier) => [
      tier,
      {
        preferred: grades.tierRunners?.[tier] ?? "",
        ...Object.fromEntries(
          PROVIDERS.map((runner) => [
            runner,
            grades.tiers[tier]?.[runner] ?? tierDefaults[tier][runner],
          ]),
        ),
      },
    ]),
  );
}
function savedGrades(grades: Grades, cells: TierTable) {
  let next = grades;
  for (const tier of tierNames) {
    next = setTierRunner(next, tier, cells?.[tier]?.preferred ?? "");
    for (const runner of PROVIDERS) {
      const cell = cells?.[tier]?.[runner];
      if (!cell)
        throw textError((t) => t("Check the model tier table.", "모델 등급표를 확인해 주세요."));
      next = setTier(next, tier, runner, cell);
    }
  }
  return next;
}
export async function rendererTiers(operation: unknown, input: unknown, scope: TierScope = {}) {
  const chosen = text(scope.preset) || DEFAULT_TIER_PRESET;
  const empty = (): Grades => ({ tiers: {}, tierRunners: {} });
  let state: Preferences;
  if (operation === "get") state = await loadPreferences();
  else if (operation === "reset")
    state = await updatePreferences((previous) => withGrades(previous, chosen, empty));
  else if (operation === "save")
    state = await updatePreferences((previous) =>
      withGrades(previous, chosen, (grades) => savedGrades(grades, input as TierTable)),
    );
  else
    throw textError((t) =>
      t("This tier table action isn't supported.", "지원하지 않는 등급표 작업입니다."),
    );
  const bot = text(scope.bot);
  return tierTable(state, bot ? presetOfBot(state, bot) : chosen);
}
export async function rendererTierPresets(args: Record<string, unknown>): Promise<TierPresetList> {
  const id = text(args.id);
  const name = text(args.name);
  const bots = Array.isArray(args.bots) ? args.bots.filter((b) => typeof b === "string") : [];
  const changes: Record<string, (p: Preferences) => Preferences> = {
    create: (p) => addTierPreset(p, id, name, text(args.from) || undefined),
    rename: (p) => renameTierPreset(p, id, name),
    remove: (p) => removeTierPreset(p, id),
    assign: (p) => assignTierPreset(p, bots, text(args.preset) || DEFAULT_TIER_PRESET),
  };
  const operation = text(args.operation);
  if (operation === "list") return listTierPresets(await loadPreferences());
  const change = changes[operation];
  if (!change)
    throw textError((t) =>
      t("This preset action isn't supported.", "지원하지 않는 프리셋 작업입니다."),
    );
  return listTierPresets(await updatePreferences(change));
}
