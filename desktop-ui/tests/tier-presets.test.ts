import assert from "node:assert/strict";
import { test } from "node:test";
import * as prefs from "../src/features/organizations/preferences.ts";
import * as presets from "../src/features/organizations/tier-presets.ts";
import { textFor } from "../src/lib/translation.ts";

const cell = (model: string) => ({ model, effort: "low" });

test("saved profiles keep working and malformed presets are refused", () => {
  const plain = prefs.readPreferences({ tiers: {} });
  assert.deepEqual(presets.listTierPresets(plain), {
    presets: [{ id: "default", name: "Default" }],
    bots: {},
  });
  const standard = presets.listTierPresets(plain).presets[0];
  assert.equal(presets.presetName(textFor("ko"), standard), "기본");
  assert.equal(presets.presetName(textFor("en"), { ...standard, name: "기본" }), "Default");
  const legacy = prefs.readPreferences({
    tierPresets: [{ id: "old", name: "Default", tiers: {} }],
  });
  assert.equal(presets.listTierPresets(legacy).presets[1].name, "Default");
  const saved = prefs.readPreferences({
    tierPresets: [{ id: "a", name: "Thrifty", tiers: { build: { codex: cell("small") } } }],
    botTierPresets: { writer: "a" },
  });
  assert.equal(presets.presetOfBot(saved, "writer"), "a");
  for (const broken of [
    { tierPresets: {} },
    { tierPresets: [{ id: "a", name: 3, tiers: {} }] },
    { tierPresets: [{ id: "a", name: "A", tiers: { other: {} } }] },
    { tierPresets: [{ id: "a", name: "A", tiers: {}, tierRunners: { build: "unknown" } }] },
    { botTierPresets: [] },
    { botTierPresets: { writer: 1 } },
  ]) {
    assert.throws(() => prefs.readPreferences(broken), /Invalid/, JSON.stringify(broken));
  }
});

test("a preset is a copy that changes on its own, and a bot follows the preset it picked", () => {
  let state = prefs.setTier(prefs.defaults(), "build", "claude", cell("sonnet"));
  state = presets.addTierPreset(state, "a", "Thrifty");
  assert.deepEqual(presets.gradesOf(state, "a").tiers.build?.claude, cell("sonnet"));
  state = presets.withGrades(state, "a", (grades) =>
    prefs.setTier(grades, "build", "claude", cell("haiku")),
  );
  assert.deepEqual(state.tiers.build?.claude, cell("sonnet"), "the default table is untouched");
  assert.deepEqual(presets.gradesOf(state, "a").tiers.build?.claude, cell("haiku"));

  state = presets.addTierPreset(state, "b", "Careful", "a");
  assert.deepEqual(presets.gradesOf(state, "b").tiers.build?.claude, cell("haiku"));
  state = presets.assignTierPreset(state, ["writer", "editor"], "a");
  state = presets.assignTierPreset(state, ["editor"], "b");
  assert.deepEqual(presets.listTierPresets(state).bots, { writer: "a", editor: "b" });
  assert.deepEqual(presets.gradesOf(state, presets.presetOfBot(state, "writer")).tiers.build, {
    claude: cell("haiku"),
  });
  state = presets.assignTierPreset(state, ["editor"], "default");
  assert.deepEqual(presets.listTierPresets(state).bots, { writer: "a" });

  state = presets.renameTierPreset(state, "a", "  Lean  ");
  assert.deepEqual(
    presets.listTierPresets(state).presets.map((p) => p.name),
    ["Default", "Lean", "Careful"],
  );
  state = presets.removeTierPreset(state, "a");
  assert.equal(presets.presetOfBot(state, "writer"), "default", "its bots go back to default");
  assert.deepEqual(presets.gradesOf(state, "a"), presets.gradesOf(state, "default"));
});

test("preset names must be present, short and unique, and the default preset stays", () => {
  const state = presets.addTierPreset(prefs.defaults(), "a", "Thrifty");
  for (const name of ["", "   ", "기본", "Default", "dEfAuLt", "thrifty", "x".repeat(41)]) {
    assert.throws(
      () => presets.addTierPreset(state, "b", name),
      { code: "invalidName", limit: 40 },
      name,
    );
  }
  assert.throws(() => presets.renameTierPreset(state, "default", "Other"), {
    code: "renameDefault",
  });
  assert.throws(() => presets.removeTierPreset(state, "default"), { code: "removeDefault" });
  assert.throws(() => presets.assignTierPreset(state, ["writer"], "missing"), { code: "missing" });
  assert.throws(() => presets.addTierPreset(state, "a", "Again"), { code: "duplicate" });
});

test("settings make a preset, change only its table, move bots to it and remove it", async (t) => {
  const { resolve } = await import("node:path");
  const { mountDesktop } = await import("../../tests/desktop/dom-fixture.mjs");
  const { buildUi } = await import("../../tests/support/ui.mjs");
  const src = resolve(import.meta.dirname, "../src");
  const bundle = await buildUi({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { ModelTierSettings } from "./components/model-tier-settings";
        window.mount = () => createRoot(document.getElementById("root")).render(<ModelTierSettings />);
      `,
    },
    plugins: [
      {
        name: "preset-commands",
        setup(builder) {
          builder.onLoad({ filter: /\/lib\/workspace\.ts$/ }, () => ({
            resolveDir: src,
            contents: `
            import { rendererTierPresets, rendererTiers } from "./lib/host-settings";
            window.changePreset = rendererTierPresets;
            export const nativeWorkspace = true, remoteWorkspace = false;
            export async function call(name, args) {
              if (name === "model_catalog") return [];
              if (name === "tier_presets") return rendererTierPresets(args);
              if (name !== "model_tiers") throw Error(name);
              return rendererTiers(args.operation, args.input, args);
            }
          `,
          }));
          builder.onResolve({ filter: /^@\/lib\/bots$/ }, () => ({
            path: "bots",
            namespace: "stub",
          }));
          builder.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: `const bots=[{id:"writer",name:"Writer"},{id:"editor",name:"Editor"}];export const useBots=()=>bots;`,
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
  const w = doc.defaultView;
  doc.documentElement.lang = "ko";
  w.mount();
  const labelled = (label: string) => doc.querySelector(`[aria-label="${label}"]`);
  const choose = async (label: string, option: string) => {
    labelled(label).click();
    const item = await find(
      () => [...doc.querySelectorAll('[role="option"]')].find((el) => el.textContent === option),
      option,
    );
    item.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  };
  await find(() => doc.querySelector(".model-tier-row"), "tier table");
  assert.equal(labelled("고칠 프리셋").textContent, "기본");
  const rows = () => doc.querySelectorAll(".model-tier-row").length;
  assert.equal(rows(), 6);
  assert.ok(labelled("윤문 우선 AI"), "the default table has the polish row");
  assert.ok(!doc.querySelector("select, input[type=checkbox]"), "only the shared controls");

  assert.equal(labelled("Writer 프리셋").textContent, "기본");
  await view.click("새 프리셋");
  const name = await find(() => labelled("프리셋 이름"), "name field");
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(name), "value")?.set?.call(name, "Lean");
  name.dispatchEvent(new w.Event("input", { bubbles: true }));
  await view.click("추가");
  await find(() => labelled("고칠 프리셋").textContent === "Lean", "the new preset is open");
  const made = state.tierPresets?.[0];
  assert.equal(made?.name, "Lean");
  await find(() => rows() === 5, "a bot preset shows only the five bot rows");
  assert.ok(!labelled("윤문 우선 AI"), "no polish row in a bot preset");

  await choose("설계 우선 AI", "Gemini");
  await find(() => doc.body.textContent.includes("저장하지 않은 변경이 있어요"), "draft");
  assert.ok(labelled("고칠 프리셋").disabled, "finish this preset before opening another");
  await view.click("저장");
  await find(() => !doc.body.textContent.includes("저장하지 않은 변경이 있어요"), "saved");
  assert.deepEqual(state.tierPresets?.[0]?.tierRunners, { design: "gemini" });
  assert.deepEqual(state.tierRunners, {}, "the default table did not change");

  const unset = "지정 안 함 (대화의 AI 그대로)";
  await choose("설계 우선 AI", unset);
  await find(() => labelled("설계 우선 AI").textContent === unset, "preset draft");
  await view.click("저장");
  await find(() => !doc.body.textContent.includes("저장하지 않은 변경이 있어요"), "preset cleared");
  assert.deepEqual(state.tierPresets?.[0]?.tierRunners, {});
  await choose("Writer 프리셋", "Lean");
  await find(() => state.botTierPresets?.writer === made?.id, "one bot moved");
  assert.equal(state.botTierPresets?.editor, undefined);
  await choose("모든 봇의 프리셋", "Lean");
  await find(() => state.botTierPresets?.editor === made?.id, "every bot moved");

  labelled("Lean 삭제").click();
  await view.click("삭제 확인");
  await find(() => labelled("고칠 프리셋").textContent === "기본", "back to the default preset");
  assert.deepEqual(state.tierPresets, []);
  assert.deepEqual(state.botTierPresets, {});
  doc.documentElement.lang = "en";
  await assert.rejects(w.changePreset({ operation: "create", id: "new", name: "기본" }), {
    message: "Enter a unique preset name between 1 and 40 characters long.",
  });
  await assert.rejects(w.changePreset({ operation: "remove", id: "default" }), {
    message: "You can't delete the default preset.",
  });
  doc.documentElement.lang = "ko";
  await view.click("새 프리셋");
  const reserved = await find(() => labelled("프리셋 이름"), "reserved name");
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(reserved), "value")?.set?.call(
    reserved,
    "Default",
  );
  reserved.dispatchEvent(new w.Event("input", { bubbles: true }));
  await view.click("추가");
  await find(
    () =>
      doc.body.textContent.includes(
        "프리셋 이름은 다른 프리셋과 겹치지 않게 1~40자로 적어 주세요.",
      ),
    "localized validation",
  );
});
