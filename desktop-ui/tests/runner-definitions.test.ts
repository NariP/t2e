import assert from "node:assert/strict";
import { test } from "node:test";
import * as providers from "../src/features/onboarding/runner-definitions.ts";

test("a fourth definition joins the choices and tier defaults", () => {
  const fake = {
    ...providers.runnerDefinitions[0],
    id: "fake",
    label: "Fake",
    longName: "Fake AI",
  };
  const list = providers.providerList<string>([...providers.runnerDefinitions, fake]);
  assert.equal(list.ids[3], "fake");
  assert.equal(list.byId.fake.onboardingName, "Claude Code");
  assert.equal(list.byId.fake.reviewer, "codex");
  assert.equal(list.name("fake", true), "Fake AI");
  assert.deepEqual(list.tiers("lead").fake, { model: "opus", effort: "medium" });
});
