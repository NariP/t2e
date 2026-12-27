import assert from "node:assert/strict";
import test from "node:test";
import {
  defaults,
  modelForTier,
  readPreferences,
} from "../../desktop-ui/src/features/organizations/preferences.ts";
import {
  parseSettingCommand,
  preferenceNames,
  preferenceValue,
  setPreferenceValue,
} from "../../desktop-ui/src/features/organizations/settings-catalog.ts";
const STATIC_PREFERENCE_VALUES = {
  "ui.theme": "dark",
  "sidebar.collapsed": "true",
  "bot.motion": "false",
  "history.days": "42",
  "review.first": "codex",
  "review.second": "claude",
  "debug.stalls": "true",
  "privacy.enabled": "true",
};

function fixtureValueForKey(key) {
  if (key.startsWith("tier.") && key.endsWith(".preferred")) return "gemini";
  if (key.startsWith("tier.") || key.startsWith("model.") || key.startsWith("effort.")) {
    return key.endsWith(".model") || key.startsWith("model.") ? "fixture" : "high";
  }
  return STATIC_PREFERENCE_VALUES[key];
}

test("localized settings commands and the typed profile catalog round-trip every cell in saved profiles", () => {
  assert.deepEqual(parseSettingCommand("설정 변경 봇 움직임 끄기"), {
    key: "bot.motion",
    value: "끄기",
  });
  assert.deepEqual(parseSettingCommand("settings get tier.build.codex.effort"), {
    key: "tier.build.codex.effort",
  });
  assert.equal(parseSettingCommand("write about settings"), null);
  let p = readPreferences({ theme: "system", models: { claude: "", codex: "", gemini: "" } });
  for (const key of preferenceNames()) {
    const testValue = fixtureValueForKey(key);
    assert.notEqual(testValue, undefined, key);
    p = setPreferenceValue(p, key, testValue);
    assert.equal(
      preferenceValue(readPreferences(JSON.parse(JSON.stringify(p))), key),
      testValue,
      key,
    );
  }
  assert.throws(() => setPreferenceValue(p, "history.days", "-1"));
  assert.throws(() => setPreferenceValue(p, "debug.stalls", "maybe"));
  assert.throws(() => setPreferenceValue(p, "model.codex", "bad\nmodel"));
  assert.throws(() => setPreferenceValue(p, "effort.codex", "unrecognized"));
  for (const tier of ["lead", "design", "review", "build", "light", "polish"])
    assert.ok(preferenceNames().includes(`tier.${tier}.preferred`), tier);
  assert.equal(p.tierRunners.polish, "gemini");
  assert.equal(preferenceValue(defaults(), "tier.polish.preferred"), "claude");
  for (const refused of ["default", "", "openai"])
    assert.throws(() => setPreferenceValue(p, "tier.lead.preferred", refused), refused);
  const q = setPreferenceValue(defaults(), "effort.codex", "low");
  assert.equal(modelForTier(q, "light", "codex").effort, "low");
});
