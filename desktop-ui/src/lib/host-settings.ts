import {
  type Preferences,
  setTier,
  tierNames,
} from "../../../src/features/organizations/preferences";
import {
  loadPreferences,
  updatePreferences,
} from "../../../src/features/organizations/preferences-store";
import {
  preferenceValue,
  setPreferenceValue,
} from "../../../src/features/organizations/settings-catalog";
import type { TierTable } from "./model-tiers";
import { PROVIDERS } from "./providers";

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
function settingsMap(p: Preferences) {
  const pairs: string[][] = [];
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
    state = await updatePreferences((previous) => ({ ...previous, tiers: {} }));
  else if (operation === "save")
    state = await updatePreferences((previous) => {
      const cells = input as TierTable;
      let next = previous;
      for (const tier of tierNames)
        for (const runner of PROVIDERS) {
          const cell = cells?.[tier]?.[runner];
          if (!cell) throw Error("모델 등급표를 확인해 주세요.");
          next = setTier(next, tier, runner, cell);
        }
      return next;
    });
  else throw Error("지원하지 않는 등급표 작업입니다.");
  return Object.fromEntries(
    tierNames.map((tier) => [
      tier,
      Object.fromEntries(
        PROVIDERS.map((runner) => [
          runner,
          state.tiers[tier]?.[runner] ?? {
            model: state.models[runner],
            effort: state.efforts[runner],
          },
        ]),
      ),
    ]),
  );
}
