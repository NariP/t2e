import {
  type Preferences,
  setTier,
  setTierRunner,
  tierNames,
} from "../features/organizations/preferences";
import { loadPreferences, updatePreferences } from "../features/organizations/preferences-store";
import { preferenceValue, setPreferenceValue } from "../features/organizations/settings-catalog";
import type { TierTable } from "./model-tiers";
import { PROVIDERS } from "./providers";
import tierDefaults from "./tier-defaults.json";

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
  if (!Array.isArray(items)) throw Error("설정 목록을 확인해 주세요.");
  return settingsMap(
    await updatePreferences((previous) =>
      items.reduce<Preferences>((next, row) => {
        const own = local[row.key];
        if (own && typeof row.value === "string") return own[1](next, row.value);
        const key = keys.get(row.key);
        if (!key || typeof row.value !== "string") throw Error("지원하지 않는 설정입니다.");
        return setPreferenceValue(next, key, row.value);
      }, previous),
    ),
  );
}
export async function rendererTiers(operation: unknown, input: unknown) {
  let state: Preferences;
  if (operation === "get") state = await loadPreferences();
  else if (operation === "reset")
    state = await updatePreferences((previous) => ({ ...previous, tiers: {}, tierRunners: {} }));
  else if (operation === "save")
    state = await updatePreferences((previous) => {
      const cells = input as TierTable;
      let next = previous;
      for (const tier of tierNames) {
        next = setTierRunner(next, tier, cells?.[tier]?.preferred ?? "");
        for (const runner of PROVIDERS) {
          const cell = cells?.[tier]?.[runner];
          if (!cell) throw Error("모델 등급표를 확인해 주세요.");
          next = setTier(next, tier, runner, cell);
        }
      }
      return next;
    });
  else throw Error("지원하지 않는 등급표 작업입니다.");
  return Object.fromEntries(
    tierNames.map((tier) => [
      tier,
      {
        preferred: state.tierRunners?.[tier] ?? "",
        ...Object.fromEntries(
          PROVIDERS.map((runner) => [
            runner,
            state.tiers[tier]?.[runner] ?? tierDefaults[tier][runner],
          ]),
        ),
      },
    ]),
  );
}
