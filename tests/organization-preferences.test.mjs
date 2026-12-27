import assert from "node:assert/strict";
import test from "node:test";
import {
  addOrganization,
  emptyDirectory,
  saveAccount,
} from "../desktop-ui/src/features/organizations/policy.ts";
import {
  applyPreferenceCommand,
  defaults,
  readPreferences,
  visibleDirectory,
  visibleResource,
} from "../desktop-ui/src/features/organizations/preferences.ts";
test("existing profiles get defaults, preference utterances change native settings without an AI call", () => {
  let s = readPreferences(null);
  assert.deepEqual(s, defaults());
  s = applyPreferenceCommand(s, "다크 모드").state;
  assert.equal(s.theme, "dark");
  s = applyPreferenceCommand(s, "코덱스 기본 모델 test-model").state;
  assert.equal(s.models.codex, "test-model");
  assert.equal(applyPreferenceCommand(s, "show codex default model").text, "test-model");
  assert.equal(applyPreferenceCommand(s, "unknown"), null);
  assert.throws(() => readPreferences({ theme: "broken" }));
});
test("privacy removes hidden entries from presentation alone, stable identities on no change, reversible", () => {
  let d = addOrganization(emptyDirectory(), "studio", "Studio");
  d = saveAccount(d, {
    id: "k",
    label: "Key",
    owner: "studio",
    scope: ["personal", "studio"],
    service: "mail",
  });
  d = {
    ...d,
    current: "studio",
    git: {
      profiles: [{ id: "p", org: "studio", name: "Hidden", email: "q@example.invalid" }],
      bindings: [],
    },
  };
  const p = {
    ...defaults().privacy,
    enabled: true,
    organizations: ["studio"],
    bots: ["hidden-bot"],
  };
  assert.equal(visibleResource(p, "personal", "hidden-bot"), false);
  assert.equal(visibleResource(p, "studio"), false);
  assert.equal(visibleDirectory(d, defaults().privacy), d);
  const masked = visibleDirectory(d, p);
  assert.equal(masked.current, null);
  assert.deepEqual(
    masked.organizations.map((o) => o.id),
    ["personal"],
  );
  assert.deepEqual(masked.accounts, []);
  assert.deepEqual(masked.git.profiles, []);
  assert.deepEqual(d.accounts[0].scope, ["personal", "studio"]);
});

test("all five bot grades and the polish row resolve model and effort per runner with an independent fallback", async () => {
  const { modelForTier, setTier, tierNames } = await import(
    "../desktop-ui/src/features/organizations/preferences.ts"
  );
  let s = defaults();
  assert.deepEqual(tierNames, ["lead", "design", "review", "build", "light", "polish"]);
  s = { ...s, models: { ...s.models, codex: "default-build" } };
  s = setTier(s, "review", "codex", { model: "specific-review", effort: "high" });
  assert.deepEqual(modelForTier(s, "review", "codex"), {
    model: "specific-review",
    effort: "high",
  });
  assert.deepEqual(modelForTier(s, "build", "codex"), { model: "default-build", effort: "" });
  assert.deepEqual(modelForTier(s, "review", "claude"), { model: "", effort: "" });
});

test("a broken entry in the hidden lists does not lock the settings or show what was hidden", () => {
  const read = (organizations, bots) =>
    readPreferences({ privacy: { enabled: true, organizations, bots } }).privacy;
  assert.deepEqual(read(["work", null, 7], [null, "bot"]), {
    enabled: true,
    organizations: ["work"],
    bots: ["bot"],
  });
  assert.deepEqual(read("work", "bot"), { enabled: true, organizations: ["work"], bots: ["bot"] });
  assert.throws(() => read({ work: true }, []), /Invalid preferences/);
});
