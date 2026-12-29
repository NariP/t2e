import assert from "node:assert/strict";
import { test } from "node:test";
import * as providers from "../src/features/onboarding/runner-definitions.ts";
import type { TierKey } from "../src/lib/model-tiers.ts";

test("every runner declares the install command and guide the connection guide shows", () => {
  assert.deepEqual(
    providers.runnerDefinitions.map((d) => [d.id, d.install.command, d.install.docsUrl]),
    [
      [
        "claude",
        "npm install -g @anthropic-ai/claude-code",
        "https://docs.anthropic.com/en/docs/claude-code/overview",
      ],
      ["codex", "npm install -g @openai/codex", "https://github.com/openai/codex"],
      [
        "gemini",
        "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        "https://antigravity.google/docs/getting-started?tab=cli",
      ],
    ],
  );
  for (const { program, install } of providers.runnerDefinitions)
    assert.ok(!install.command.startsWith(`${program} `), "an install command installs the CLI");
});

test("runner order, names, login, reviewers and tier cells match the shipped values", () => {
  assert.deepEqual(providers.PROVIDERS, ["claude", "codex", "gemini"]);
  const expected = [
    ["Claude", "Claude Code", "claude", ["auth", "login"], "codex", "codex"],
    ["Codex", "Codex", "codex", ["login"], "claude", "claude"],
    ["Gemini", "Gemini", "agy", ["login"], "codex", "claude"],
  ];
  const tiers = [
    ["opus:medium", "opus:high", "fable:medium:opus", "sonnet:medium", "haiku:", "haiku:"],
    [
      "gpt-6-sol:high",
      "gpt-6-sol:xhigh",
      "gpt-6-astra:medium",
      "gpt-6-sol:medium",
      "gpt-6-luna:low",
      "gpt-6-luna:low",
    ],
    [
      "gemini-4-neon:medium",
      "gemini-4-neon:high",
      "gemini-4-neon:medium",
      "gemini-4-neon:medium",
      "gemini-4-hydrogen:low",
      "gemini-4-hydrogen:low",
    ],
  ];
  for (const [i, id] of providers.PROVIDERS.entries()) {
    const d = providers.runnerDefinitions[i];
    assert.equal(d.id, id);
    assert.equal(d.onboardingName, ["Claude Code", "Codex", "Gemini (Antigravity)"][i]);
    assert.deepEqual(
      d.chat,
      [
        { model: "opus", effort: "" },
        { model: "gpt-6-astra", effort: "high" },
        { model: "gemini-4-neon", effort: "high" },
      ][i],
    );
    assert.deepEqual(
      d.efforts,
      i === 0 ? ["", "low", "medium", "high", "xhigh", "max"] : ["low", "medium", "high", "xhigh"],
    );
    assert.deepEqual(
      [
        providers.providerName(id),
        providers.providerName(id, true),
        d.program,
        d.login,
        d.reviewer,
        d.firstReviewer,
      ],
      expected[i],
    );
    assert.deepEqual(
      ["lead", "design", "review", "build", "light", "polish"].map((key) => {
        const cell = d.tiers[key as TierKey];
        return [cell.model, cell.effort, cell.fallback].filter((v) => v !== undefined).join(":");
      }),
      tiers[i],
    );
  }
});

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
