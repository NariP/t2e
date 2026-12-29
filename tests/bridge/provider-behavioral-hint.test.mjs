import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  dedicatedDescriptions,
  description,
  fixedRules,
  offer,
} from "../../integrations/agent-bridge/app-tools.ts";
import {
  composeFullContext,
  providerBehavioralHint,
} from "../../integrations/agent-bridge/context.ts";
import { runners } from "../../integrations/agent-bridge/runners.ts";

const declared = JSON.parse(
  readFileSync(new URL("../../src-tauri/declarations/core-tools.json", import.meta.url), "utf8"),
);
const toolNames = declared.map((tool) => tool.name);

test("built-in runners expose distinct short behavioral hints", () => {
  const hints = [
    runners.claude.behavioralHint,
    runners.codex.behavioralHint,
    runners.gemini.behavioralHint,
  ];
  for (const hint of hints) {
    assert.equal(typeof hint, "string");
    assert.ok(hint.trim().length > 0);
    assert.ok(hint.length <= 300, `hint too long: ${hint.length}`);
  }
  assert.equal(new Set(hints).size, 3);
  assert.equal(providerBehavioralHint({ provider: "claude" }), runners.claude.behavioralHint);
  assert.equal(providerBehavioralHint({ provider: "codex" }), runners.codex.behavioralHint);
  assert.equal(providerBehavioralHint({ provider: "gemini" }), runners.gemini.behavioralHint);
});

test("custom API providers infer model family hints deterministically", () => {
  const claudeApi = providerBehavioralHint({
    api: {
      protocol: "anthropic-api",
      baseUrl: "https://api.example.com",
      model: "claude-sonnet-4-6",
    },
  });
  assert.equal(claudeApi, runners.claude.behavioralHint);

  for (const model of ["gpt-5.4", "o3-mini", "codex-mini"]) {
    const codexApi = providerBehavioralHint({
      api: { protocol: "openai-compatible", baseUrl: "https://api.example.com", model },
    });
    assert.equal(codexApi, runners.codex.behavioralHint, model);
  }

  const geminiApi = providerBehavioralHint({
    api: {
      protocol: "openai-compatible",
      baseUrl: "https://api.example.com",
      model: "gemini-2.5-pro",
    },
  });
  assert.equal(geminiApi, runners.gemini.behavioralHint);

  const localApi = providerBehavioralHint({
    api: {
      protocol: "openai-compatible",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5-coder:32b",
    },
  });
  assert.ok(localApi.length > 0 && localApi.length <= 300);
  assert.notEqual(localApi, runners.claude.behavioralHint);
  assert.notEqual(localApi, runners.codex.behavioralHint);
  assert.notEqual(localApi, runners.gemini.behavioralHint);

  const genericAnthropic = providerBehavioralHint({
    api: {
      protocol: "anthropic-api",
      baseUrl: "https://api.example.com",
      model: "custom-model-v1",
    },
  });
  assert.equal(genericAnthropic, localApi);
});

test("explicit systemHint overrides api.systemHint and presets with whitespace fallback", () => {
  const override = providerBehavioralHint({
    provider: "claude",
    systemHint: "  Keep replies under 3 lines.  ",
    api: {
      protocol: "openai-compatible",
      baseUrl: "https://api.example.com",
      model: "gpt-5.4",
      systemHint: "API hint",
    },
  });
  assert.equal(override, "Keep replies under 3 lines.");

  const apiOverride = providerBehavioralHint({
    provider: "codex",
    systemHint: "   ",
    api: {
      protocol: "openai-compatible",
      baseUrl: "https://api.example.com",
      model: "gpt-5.4",
      systemHint: "  Custom API policy  ",
    },
  });
  assert.equal(apiOverride, "Custom API policy");

  const whitespaceFallback = providerBehavioralHint({
    provider: "gemini",
    systemHint: "\n\t  ",
  });
  assert.equal(whitespaceFallback, runners.gemini.behavioralHint);
});

test("empty config returns empty behavioral hint", () => {
  assert.equal(providerBehavioralHint({}), "");
});

test("composeFullContext preserves cache prefix invariance and updates on model switch", () => {
  offer(toolNames, declared);

  const base = {
    context: "T2E Workspace",
    provider: "claude",
    appTools: true,
    readOnly: false,
    prompt: "first prompt",
  };
  const turnOne = composeFullContext(base);
  const turnTwo = composeFullContext({
    ...base,
    prompt: "second prompt",
    contextUpdate: "## Dynamic\n- changed",
    resume: "22222222-2222-4222-8222-222222222222",
  });

  assert.equal(turnTwo, turnOne);
  assert.ok(turnOne.includes("T2E Workspace"));
  assert.ok(turnOne.includes(fixedRules(base)));
  assert.ok(turnOne.endsWith(runners.claude.behavioralHint));

  const switchedCodex = composeFullContext({ ...base, provider: "codex" });
  const switchedGemini = composeFullContext({ ...base, provider: "gemini" });
  assert.ok(switchedCodex.endsWith(runners.codex.behavioralHint));
  assert.ok(switchedGemini.endsWith(runners.gemini.behavioralHint));
  assert.notEqual(turnOne, switchedCodex);
  assert.notEqual(switchedCodex, switchedGemini);

  const readOnly = composeFullContext({ ...base, readOnly: true });
  assert.ok(!readOnly.includes(fixedRules(base)));
  assert.equal(readOnly, `T2E Workspace\n${runners.claude.behavioralHint}`);

  const noAppTools = composeFullContext({ ...base, appTools: false });
  assert.equal(noAppTools, `T2E Workspace\n${runners.claude.behavioralHint}`);
});

test("turn-1 fixed prefix plus behavioral hint stays within 6,000 characters", () => {
  offer([...toolNames, "playwright_browser"], declared);
  for (const provider of ["claude", "codex", "gemini"]) {
    const config = { provider, botTask: true };
    const total = [
      description(),
      ...Object.values(dedicatedDescriptions()),
      fixedRules(config),
      providerBehavioralHint(config),
    ]
      .filter(Boolean)
      .join("\n").length;
    assert.ok(total <= 6000, `${provider} prefix exceeded 6000 chars: ${total}`);
  }
});

test("the final-answer rule names every task_result status and the quick call shows its fields", () => {
  offer(toolNames, declared);
  assert.match(
    fixedRules({ provider: "claude" }),
    /record task_result \(status completed\|incomplete\|needs_input\)/,
  );
  assert.match(description(), /task_result \{"status":"completed","summary":"","evidence":\[""\]/);
});
