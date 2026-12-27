import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import * as prefs from "../src/features/organizations/preferences.ts";

test("tier preferences accept old profiles and validate runner names and roles", () => {
  const legacy = prefs.readPreferences({ tiers: {} });
  assert.deepEqual(legacy.tierRunners, {});
  const saved = prefs.readPreferences({ tierRunners: { design: "gemini", lead: "codex" } });
  const cleared = prefs.setTierRunner(saved, "design", "");
  assert.deepEqual(cleared.tierRunners, { lead: "codex" });
  assert.deepEqual(saved.tierRunners, { design: "gemini", lead: "codex" });
  for (const tierRunners of [null, [], { design: "unknown" }, { build: "" }, { other: "claude" }]) {
    assert.throws(() => prefs.readPreferences({ tierRunners }), /Invalid/);
  }
});

for (const [language, label] of [
  ["en", "Not set (keeps the conversation's AI)"],
  ["ko", "지정 안 함 (대화의 AI 그대로)"],
]) {
  test(`the tier table and bot summary show unset in ${language}`, async (t) => {
    await checkTable(t, language, label);
  });
}

async function checkTable(t: TestContext, language: string, label: string) {
  const src = resolve(import.meta.dirname, "../src");
  const bundle = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { ModelTierSettings } from "./components/model-tier-settings";
        import { BotTierPicker } from "./components/bot-tier-picker";
        window.mount = () => createRoot(document.getElementById("root")).render(<><ModelTierSettings /><BotTierPicker botId="" provider="codex" manageLabel="Manage" /></>);
      `,
    },
    plugins: [
      {
        name: "tier-commands",
        setup(builder) {
          builder.onLoad({ filter: /\/lib\/workspace\.ts$/ }, () => ({
            resolveDir: src,
            contents: `
            import { rendererTiers } from "./lib/host-settings";
            export const nativeWorkspace = true, remoteWorkspace = false;
            window.requests = [];
            export async function call(name, args) {
              if (name === "model_catalog") return [];
              if (name !== "model_tiers") throw Error(name);
              window.requests.push(args);
              return rendererTiers(args.operation, args.input);
            }
          `,
          }));
        },
      },
    ],
    alias: { "@": src },
    bundle: true,
    write: false,
    jsx: "automatic",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  let state = prefs.defaults();
  const view = mountDesktop(bundle.outputFiles[0].text, {
    async invoke(name: string, args: { value: prefs.Preferences }) {
      if (name === "read_profile_section") return state;
      if (name === "write_profile_section") {
        state = structuredClone(args.value);
        return;
      }
      throw Error(name);
    },
  });
  t.after(() => view.close());
  const { doc, find } = view;
  doc.documentElement.lang = language;
  doc.defaultView.mount();
  await find(() => doc.querySelector(".model-tier-row"), "tier table");
  const selector = doc.querySelector('[aria-label$=" preferred AI"], [aria-label$=" 우선 AI"]');
  assert.equal(selector.textContent, label);
  const summary = await find(() => doc.querySelector(".bot-tier-picker li"), "bot summary");
  assert.ok(summary.textContent.includes(label), summary.textContent);
  if (language === "en") return;
  const selectors = [...doc.querySelectorAll('[aria-label$=" 우선 AI"]')];
  assert.deepEqual(
    selectors.map((el) => el.getAttribute("aria-label")),
    ["지휘", "설계", "점검", "실행", "가벼움", "윤문"].map((name) => `${name} 우선 AI`),
  );
  const polishRow = selectors[5].closest(".model-tier-row");
  assert.match(polishRow.textContent, /글 다듬기/);
  assert.equal(
    doc.querySelector('[aria-label="윤문 Claude 모델"]').textContent,
    doc.querySelector('[aria-label="가벼움 Claude 모델"]').textContent,
  );
  assert.equal(
    doc.querySelector('[aria-label="윤문 Gemini 모델"]').textContent,
    doc.querySelector('[aria-label="가벼움 Gemini 모델"]').textContent,
  );
  assert.ok(selectors.every((el) => el.textContent === label));
  assert.ok(!doc.body.textContent.includes("봇 기본"));
  const design = selectors[1];
  async function choose(name: string) {
    design.click();
    const option = await find(
      () => [...doc.querySelectorAll('[role="option"]')].find((el) => el.textContent === name),
      name,
    );
    option.dispatchEvent(
      new doc.defaultView.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await find(() => design.textContent === name, "draft design");
  }
  await choose("Gemini");
  assert.deepEqual(state.tierRunners, {});
  assert.ok(doc.body.textContent.includes("저장하지 않은 변경이 있어요"));
  await view.click("저장");
  await find(() => !doc.body.textContent.includes("저장하지 않은 변경이 있어요"), "saved design");
  const save = doc.defaultView.requests.find((r: { operation: string }) => r.operation === "save");
  assert.equal(save.input.design.preferred, "gemini");
  assert.equal(save.input.build.preferred, "");
  assert.deepEqual(state.tierRunners, { design: "gemini" });
  assert.equal(state.tiers.review?.claude?.fallback, "opus");
  await choose(label);
  await view.click("저장");
  await find(() => !doc.body.textContent.includes("저장하지 않은 변경이 있어요"), "saved unset");
  assert.deepEqual(state.tierRunners, {});
  await choose("Claude Code");
  await view.click("저장");
  await find(() => !doc.body.textContent.includes("저장하지 않은 변경이 있어요"), "saved Claude");
  assert.deepEqual(state.tierRunners, { design: "claude" });
  await view.click("기본값으로 되돌리기");
  await find(() => design.textContent === label, "draft reset");
  assert.deepEqual(state.tierRunners, { design: "claude" });
  await view.click("저장");
  await find(() => !doc.body.textContent.includes("저장하지 않은 변경이 있어요"), "saved reset");
  assert.deepEqual(state.tiers, {});
  assert.deepEqual(state.tierRunners, {});
}
