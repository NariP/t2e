import assert from "node:assert/strict";
import test from "node:test";
import {
  addOrganization,
  emptyDirectory,
  saveAccount,
} from "../desktop-ui/src/features/organizations/policy.ts";
import {
  defaults,
  readPreferences,
  visibleDirectory,
} from "../desktop-ui/src/features/organizations/preferences.ts";
test("existing profiles get defaults and a broken saved theme is refused", () => {
  assert.deepEqual(readPreferences(null), defaults());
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

test("the tier table lists all five bot grades and the polish row and stores model and effort per runner", async () => {
  const { setTier, tierNames } = await import(
    "../desktop-ui/src/features/organizations/preferences.ts"
  );
  assert.deepEqual(tierNames, ["lead", "design", "review", "build", "light", "polish"]);
  const s = setTier(defaults(), "review", "codex", { model: " specific-review ", effort: "high" });
  assert.deepEqual(s.tiers.review.codex, { model: "specific-review", effort: "high" });
  assert.deepEqual(s.tiers.build?.codex, defaults().tiers.build?.codex);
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
