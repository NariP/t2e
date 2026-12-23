import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import * as prefs from "../src/features/organizations/preferences.ts";
import * as presets from "../src/features/organizations/tier-presets.ts";
import type { BotAutonomy, BotScope } from "../src/lib/bots.ts";

const src = resolve(import.meta.dirname, "../src");
const bundle = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
      import { createRoot } from "react-dom/client";
      import { BotSettings } from "./components/bot-settings";
      import { readWorkspace } from "./lib/host-workspace";
      import { setOrganizations } from "./lib/orgs";
      setOrganizations([{id:"home",name:"Home"},{id:"foreign",name:"Other"}]);
      HTMLCanvasElement.prototype.getContext = () => null;
      const root = createRoot(document.getElementById("root"));
      window.unmount = () => root.unmount();
      window.start = async ({scope, minimal, canExecute}) => {
        const {bots, projects} = await readWorkspace({details:{}});
        window.loaded = bots[0];
        root.render(<BotSettings bot={{...bots[0],scope}} projects={projects}
          minimal={minimal} canExecute={canExecute}/>);
      };
    `,
  },
  plugins: [
    {
      name: "bot-settings-host",
      setup(builder) {
        builder.onLoad({ filter: /\/host-commands\.ts$/ }, () => ({
          resolveDir: resolve(src, "lib"),
          contents: `
            import { rendererTierPresets, rendererTiers } from "./host-settings";
            export const hostCommand = async (name, args) => {
              if (name === "tier_presets") return rendererTierPresets(args);
              if (name === "model_tiers") return rendererTiers(args.operation, args.input, args);
              return window.__TAURI_INTERNALS__.invoke(name, args);
            };
          `,
        }));
      },
    },
  ],
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "empty", ".webp": "dataurl", ".png": "dataurl", ".svg": "dataurl" },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env.MODE": '"test"',
    "import.meta.env.DEV": "false",
  },
}).then((r) => r.outputFiles[0].text);

async function settings(
  t: TestContext,
  scope: BotScope,
  options: {
    ask?: string[];
    minimal?: boolean;
    canExecute?: boolean;
    autonomous?: boolean;
    autonomy?: BotAutonomy;
    preferences?: prefs.Preferences;
  } = {},
) {
  const projects = [
    { id: "one", org: "home", name: "릴리즈" },
    { id: "two", org: "home", name: "검수" },
    { id: "other", org: "foreign", name: "타 조직 작업" },
    { id: "assistant", org: "home", name: "오늘 대화", assistant: true },
  ];
  const bot = {
    id: "planner",
    org: "home",
    name: "Planner",
    definition: { duty: "Plan releases", skills: [], projects: [] },
    memory: "",
    runner: "claude",
    revision: 7,
    ask: options.ask,
    autonomous: options.autonomous,
    meta: { autonomy: options.autonomy },
  };
  const patches: Record<string, unknown>[] = [];
  const saved = { preferences: options.preferences ?? prefs.defaults() };
  const view = mountDesktop(
    await bundle,
    {
      async invoke(
        name: string,
        args: {
          operation: string;
          input: { id: string; revision: number; patch: Record<string, unknown> };
          value: prefs.Preferences;
        },
      ) {
        if (name === "read_profile_section") return saved.preferences;
        if (name === "write_profile_section") {
          saved.preferences = structuredClone(args.value);
          return;
        }
        if (name === "workspace_query")
          return { revision: "1", rows: { projects, bots: [bot], sessions: [] } };
        if (name === "bot_control") {
          assert.equal(args.operation, "save");
          assert.equal(args.input.id, bot.id);
          assert.equal(args.input.revision, 7);
          patches.push(structuredClone(args.input.patch));
          return {};
        }
        if (name === "inbox_state") return { items: [], sources: [] };
        if (name === "workspace_sync")
          return {
            epoch: "test",
            revision: 1,
            reset: false,
            projects: [],
            sessions: [],
            details: [],
          };
        return null;
      },
    },
    { events: true },
  );
  const { doc, find } = view;
  const win = doc.defaultView;
  t.after(() => {
    win.unmount();
    view.close();
  });
  await win.start({ scope, minimal: options.minimal, canExecute: options.canExecute ?? true });
  const form = await find(() => doc.querySelector("form.bot-settings"), "bot settings");
  const field = (legend: string) =>
    [...form.querySelectorAll("fieldset")].find(
      (f) => f.querySelector("legend")?.textContent === legend,
    );
  const scopeField = field("범위");
  const askField = field("확인 없이 진행할 수 있는 작업");
  const save = async () => {
    await view.click("저장");
    return find(() => patches[0], "bot_control save");
  };
  return {
    scopeField,
    askField,
    field,
    save,
    form,
    find,
    view,
    patches,
    saved,
    loaded: win.loaded,
  };
}

test("legacy all only offers the bot organization and its projects", async (t) => {
  const { scopeField, save } = await settings(t, { kind: "all" });
  const radios = [...scopeField.querySelectorAll('[role="radio"]')];
  assert.deepEqual(
    radios.map((r) => r.closest("label").textContent.trim()),
    ["이 조직 전체", "프로젝트 선택"],
  );
  assert.equal(radios[0].getAttribute("aria-checked"), "true");
  assert.equal(scopeField.querySelectorAll('[role="checkbox"]').length, 0);
  assert.doesNotMatch(scopeField.textContent, /foreign/);
  assert.deepEqual((await save()).scope, { kind: "orgs", orgs: ["home"] });
});

test("project scope keeps only connected projects in the bot organization", async (t) => {
  const { scopeField, save } = await settings(t, {
    kind: "projects",
    ids: ["one", "other", "assistant", "gone", "one"],
  });
  const checks = [...scopeField.querySelectorAll('[role="checkbox"]')];
  assert.equal(checks.length, 2);
  assert.doesNotMatch(scopeField.textContent, /타 조직 작업|오늘 대화/);
  assert.equal(checks[0].getAttribute("aria-checked"), "true");
  checks[1].click();
  assert.deepEqual((await save()).scope, { kind: "projects", ids: ["one", "two"] });
});

test("changing to project scope requires an explicit project before saving", async (t) => {
  const { scopeField, save, form, find } = await settings(t, { kind: "orgs", orgs: ["foreign"] });
  const project = scopeField.querySelector('[role="radio"][value="projects"]');
  project.click();
  await find(() => scopeField.querySelector('[role="checkbox"]'), "project choices");
  const submit = [...form.querySelectorAll("button")].find((b) => b.textContent === "저장");
  assert.equal(submit.disabled, true);
  const choices = scopeField.querySelectorAll('[role="checkbox"]');
  assert.equal(choices.length, 2);
  choices[0].click();
  choices[1].click();
  assert.deepEqual((await save()).scope, { kind: "projects", ids: ["one", "two"] });
});

test("a foreign-only project scope falls back to the bot organization", async (t) => {
  const { save } = await settings(t, { kind: "projects", ids: ["other"] });
  assert.deepEqual((await save()).scope, { kind: "orgs", orgs: ["home"] });
});

test("approval choices load from the roster and toggles reach the full save patch", async (t) => {
  const { askField, save, loaded } = await settings(
    t,
    { kind: "orgs", orgs: ["home", "foreign"] },
    { ask: ["publish", "send"] },
  );
  assert.deepEqual(Array.from(loaded.ask ?? []), ["publish", "send"]);
  assert.ok(askField);
  const checks = [...askField.querySelectorAll('[role="checkbox"]')];
  assert.deepEqual(
    checks.map((c) => c.getAttribute("aria-checked")),
    ["true", "false", "true", "false"],
  );
  for (const text of [
    "배포·게시",
    "브랜치 병합",
    "외부 전송·답장",
    "작업 폴더 밖 삭제",
    "커넥터 쓰기는 별도 확인",
  ])
    assert.ok(askField.textContent.includes(text));
  checks[0].click();
  checks[1].click();
  checks[3].click();
  const patch = await save();
  assert.deepEqual(patch.scope, { kind: "orgs", orgs: ["home"] });
  assert.ok(Array.isArray(patch.ask));
  assert.deepEqual([...patch.ask].sort(), ["delete-outside", "merge", "send"]);
});

test("without saved allowances all four require confirmation and read-only users cannot edit", async (t) => {
  const { askField, scopeField, loaded } = await settings(
    t,
    { kind: "all" },
    { canExecute: false },
  );
  assert.deepEqual(Array.from(loaded.ask), []);
  assert.equal(
    askField.querySelectorAll('[role="checkbox"][aria-checked="false"]:disabled').length,
    4,
  );
  assert.equal(scopeField.querySelectorAll('[role="radio"]:disabled').length, 2);
});

test("minimal settings omit scope and approval permissions on save", async (t) => {
  const { scopeField, askField, save } = await settings(
    t,
    { kind: "all" },
    { minimal: true, ask: ["merge"] },
  );
  assert.equal(scopeField, undefined);
  assert.equal(askField, undefined);
  assert.deepEqual(Object.keys(await save()).sort(), ["autonomy", "dailyReport"]);
});

for (const [autonomous, autonomy, expected] of [
  [false, undefined, "suggest"],
  [true, undefined, "auto"],
  [false, "quiet", "quiet"],
] as const) {
  test(`desktop bot settings load and save ${expected} autonomy`, async (t) => {
    const { loaded, save } = await settings(t, { kind: "all" }, { autonomous, autonomy });
    assert.equal(loaded.autonomy, expected);
    assert.equal((await save()).autonomy, expected);
  });
}

const lean = () => {
  const cell = (model: string) => ({ model, effort: "low" });
  const state = presets.addTierPreset(
    prefs.setTier(prefs.defaults(), "lead", "claude", cell("claude-opus-5-5")),
    "lean",
    "Lean",
  );
  return presets.withGrades(state, "lean", (grades) =>
    prefs.setTier(grades, "lead", "claude", cell("claude-haiku-5-5")),
  );
};
const leadRow = (field: (legend: string) => Element | undefined) =>
  field("모델 등급표")?.querySelector("li")?.textContent ?? "";

test("bot settings show the model table and picking a preset applies it without saving the form", async (t) => {
  const { field, find, view, patches, saved } = await settings(
    t,
    { kind: "all" },
    { preferences: lean() },
  );
  const w = view.doc.defaultView;
  await find(() => /지휘.*Opus/.test(leadRow(field)), "the default table");
  assert.equal(field("모델 등급표")?.querySelectorAll("li").length, 5);
  const picker = () => view.doc.querySelector('[aria-label="이 봇의 프리셋"]');
  assert.equal(picker().textContent, "기본");
  picker().click();
  const option = await find(
    () => [...view.doc.querySelectorAll('[role="option"]')].find((el) => el.textContent === "Lean"),
    "Lean",
  );
  option.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await find(() => /지휘.*Haiku/.test(leadRow(field)), "the table of the picked preset");
  assert.equal(picker().textContent, "Lean");
  assert.deepEqual(saved.preferences.botTierPresets, { planner: "lean" });
  assert.equal(patches.length, 0, "the form was not saved");
});

test("bot settings keep the preset picker with a single preset and lock it for read-only users", async (t) => {
  const { field, find, view } = await settings(t, { kind: "all" }, { canExecute: false });
  await find(() => leadRow(field), "the default table");
  const picker = view.doc.querySelector('[aria-label="이 봇의 프리셋"]');
  assert.equal(picker?.textContent, "기본");
  assert.equal(picker.disabled, true);
});
