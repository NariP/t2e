import assert from "node:assert/strict";
import test from "node:test";
import {
  defaults,
  readPreferences,
} from "../../desktop-ui/src/features/organizations/preferences.ts";
import {
  preferenceNames,
  preferenceValue,
  setPreferenceValue,
} from "../../desktop-ui/src/features/organizations/settings-catalog.ts";
import { textFor } from "../../desktop-ui/src/lib/translation.ts";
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

test("the typed profile catalog round-trips every cell in saved profiles", () => {
  let p = readPreferences({ theme: "system", models: { claude: "", codex: "", gemini: "" } });
  for (const key of preferenceNames()) {
    const testValue = fixtureValueForKey(key);
    assert.notEqual(testValue, undefined, key);
    p = setPreferenceValue(textFor("ko"), p, key, testValue);
    assert.equal(
      preferenceValue(readPreferences(JSON.parse(JSON.stringify(p))), key),
      testValue,
      key,
    );
  }
  assert.throws(() => setPreferenceValue(textFor("ko"), p, "history.days", "-1"));
  assert.throws(() => setPreferenceValue(textFor("ko"), p, "debug.stalls", "maybe"));
  assert.throws(() => setPreferenceValue(textFor("ko"), p, "model.codex", "bad\nmodel"));
  assert.throws(() => setPreferenceValue(textFor("ko"), p, "effort.codex", "unrecognized"));
  for (const tier of ["lead", "design", "review", "build", "light", "polish"])
    assert.ok(preferenceNames().includes(`tier.${tier}.preferred`), tier);
  assert.equal(p.tierRunners.polish, "gemini");
  assert.equal(preferenceValue(defaults(), "tier.polish.preferred"), "unset");
  const cleared = setPreferenceValue(textFor("ko"), p, "tier.polish.preferred", "unset");
  assert.equal(Object.hasOwn(cleared.tierRunners, "polish"), false);
  assert.equal(cleared.tierRunners.design, "gemini");
  for (const refused of ["default", "", "openai"])
    assert.throws(
      () => setPreferenceValue(textFor("ko"), p, "tier.lead.preferred", refused),
      refused,
    );
});
