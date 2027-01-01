import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleModule, mountModule } from "../../tests/support/ui.mjs";

const bundle = bundleModule(`
  import { CustomProviderRegistry } from "./components/custom-provider-registry";
  import {
    resolveCapabilitiesForProtocol,
    validateCustomProvider,
  } from "./components/custom-provider-policy";
  import { resolveEffectiveProfile } from "./lib/runner-profiles";
  window.mod = {
    CustomProviderRegistry,
    resolveCapabilitiesForProtocol,
    validateCustomProvider,
    resolveEffectiveProfile,
  };
`);

test("CustomProviderRegistry validates endpoints and renders Guardrail 7 capability badges", async (t) => {
  const { mod, window } = mountModule(t, await bundle);
  assert.equal(
    mod.validateCustomProvider({
      name: "Local Ollama",
      protocol: "ollama-lmstudio",
      baseUrl: "http://127.0.0.1:11434/v1",
      modelId: "qwen2.5-coder:32b",
      apiKeyVaultAlias: "",
      capabilities: ["local"],
    }),
    null,
  );
  assert.ok(
    mod.validateCustomProvider({
      name: "Bad URL",
      protocol: "openai-compatible",
      baseUrl: "ftp://invalid.local",
      modelId: "gpt-custom",
      apiKeyVaultAlias: "vault:key-1",
      capabilities: ["tools"],
    }),
  );
  assert.deepEqual(structuredClone(mod.resolveCapabilitiesForProtocol("ollama-lmstudio")), [
    "local",
  ]);
  assert.ok(mod.resolveCapabilitiesForProtocol("openai-compatible").includes("tools"));

  window.localStorage.setItem(
    "t2e.custom-llm-providers",
    JSON.stringify([
      {
        id: "cp-1",
        name: "Local Ollama",
        protocol: "ollama-lmstudio",
        baseUrl: "http://127.0.0.1:11434/v1",
        modelId: "qwen2.5-coder:32b",
        apiKeyVaultAlias: "",
        capabilities: ["local"],
      },
      {
        id: "cp-2",
        name: "Anthropic Direct",
        protocol: "anthropic-api",
        baseUrl: "https://api.example.invalid/v1",
        modelId: "claude-sonnet-custom",
        apiKeyVaultAlias: "vault:anthropic-key",
        capabilities: ["tools", "vision", "codeMode"],
      },
    ]),
  );
  const rootEl = window.document.getElementById("root")!;
  mod.renderInto(rootEl, mod.CustomProviderRegistry, {});
  const text = rootEl.textContent ?? "";
  assert.match(text, /Local Ollama/);
  assert.match(text, /Anthropic Direct/);
  assert.match(text, /Tools/);
  assert.match(text, /Vision/);
  assert.match(text, /Code Mode/);
  assert.match(text, /Local/);
  assert.match(text, /Code Mode 미지원|제한/);
});

test("a pinned profile wins over the global default, which wins over the active one", async (t) => {
  const { mod } = mountModule(t, await bundle);
  const profiles = [
    { id: "prof-global", label: "Personal", isActive: false },
    { id: "prof-work", label: "Work", isActive: false },
    { id: "prof-active", label: "Active", isActive: true },
  ];
  const cases = [
    {
      globalDefaultId: "prof-global",
      pinnedProfileId: "prof-work",
      source: "pinned",
      id: "prof-work",
    },
    {
      globalDefaultId: "prof-global",
      pinnedProfileId: null,
      source: "global",
      id: "prof-global",
    },
    {
      globalDefaultId: "prof-global",
      pinnedProfileId: "gone",
      source: "global",
      id: "prof-global",
    },
    { globalDefaultId: "gone", pinnedProfileId: null, source: "fallback", id: "prof-active" },
  ];
  for (const { globalDefaultId, pinnedProfileId, source, id } of cases) {
    const resolved = mod.resolveEffectiveProfile({ profiles, globalDefaultId, pinnedProfileId });
    assert.deepEqual([resolved.source, resolved.effectiveProfile?.id], [source, id]);
  }
  assert.deepEqual(
    structuredClone(mod.resolveEffectiveProfile({ profiles: [], globalDefaultId: "gone" })),
    { source: "fallback", effectiveProfile: null },
  );
});
