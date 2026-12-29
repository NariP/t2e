import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { buildUi, mountDesktop } from "../../tests/support/ui.mjs";

const src = resolve(import.meta.dirname, "../src");
const ui = buildUi({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
 import {createRoot} from "react-dom/client";
 import {DisplayLanguageSettings} from "./components/display-language-settings";
 import {Onboarding} from "./features/onboarding/Onboarding";
 import {setDisplayLanguage} from "./lib/error-text";
 setDisplayLanguage(document.documentElement.lang);
 const screen = location.hash==="#guide" ? <Onboarding embedded/> : <DisplayLanguageSettings/>;
 createRoot(document.getElementById("root")).render(screen);
 `,
  },
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: {
    ".css": "empty",
    ".svg": "dataurl",
    ".png": "dataurl",
    ".webp": "dataurl",
    ".md": "text",
  },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env.MODE": '"test"',
    "import.meta.env.DEV": "false",
  },
});
const ready = { code: "fr", name: "Français", translated: 60, missing: 0 };
const task = { code: "ja", name: "日本語", done: 60, total: 120, running: true };
const base = { connected: true, total: 120, packs: [], active: "en", job: null, error: null };
async function open(t: TestContext, status: object, language = "en", guide = false) {
  let current = status;
  const calls: [string, unknown][] = [];
  const view = mountDesktop(
    (await ui).outputFiles[0].text,
    {
      invoke: async (command: string, args: unknown) => {
        if (command === "language_pack_status") return current;
        if (command === "read_profile_section")
          return {
            runner: "codex",
            language: guide ? null : language,
            guideFinished: false,
            chrome: {},
          };
        calls.push([command, args]);
        return null;
      },
    },
    {
      events: true,
      language,
      path: guide ? "/#guide" : "/",
      configureWindow: (w: Window) => {
        w.document.documentElement.lang = language;
      },
    },
  );
  t.after(() => view.close());
  const update = (next: object) => {
    current = next;
    view.emit("t2e:language-packs", null);
  };
  return { ...view, update, calls };
}
for (const lang of ["en", "ko"]) {
  const ko = lang === "ko";
  test(`finished tabs, updates and job events in ${lang}`, async (t) => {
    const view = await open(t, { ...base, active: "fr", packs: [{ ...ready, missing: 37 }] }, lang);
    await view.button("Français");
    await view.button(ko ? "37곳 번역하기" : "Translate 37");
    assert.match(view.doc.body.textContent, ko ? /새 문장 37곳/u : /New text in 37 places/u);
    assert.equal(view.doc.querySelectorAll("fieldset button").length, 3);
    assert.ok(view.doc.querySelector(`[title="${ko ? "다시 만들기" : "Make again"}"]`));
    view.update({ ...base, job: task });
    await view.button(ko ? "취소" : "Cancel");
    assert.match(view.doc.body.textContent, /60 \/ 120/u);
    assert.equal(view.doc.querySelectorAll("fieldset button").length, 2);
    view.update({ ...base, job: { ...task, running: false }, error: "Example error." });
    await view.button(ko ? "이어서 만들기" : "Continue");
    await view.button(ko ? "지우기" : "Delete");
    assert.match(view.doc.body.textContent, /Example error/u);
  });
  test(`an idle row requires an explicit click in ${lang}`, async (t) => {
    const view = await open(t, base, lang);
    const create = ko ? "언어팩 만들기" : "Create language pack";
    await view.button(create);
    assert.ok(view.doc.body.textContent.includes(ko ? "다른 언어" : "Other languages"));
    assert.equal(view.calls.length, 0);
    await view.click(create);
    await view.find(() => view.calls.length, "explicit creation");
    assert.deepEqual(JSON.parse(JSON.stringify(view.calls[0])), [
      "start_language_pack",
      { request: { mode: "create", code: "ja", name: "日本語" } },
    ]);
  });
  test(`connection guidance in ${lang}`, async (t) => {
    const view = await open(t, { ...base, connected: false }, lang);
    await view.find(
      () =>
        view.doc.body.textContent.includes(
          ko ? "먼저 AI를 연결해 주세요." : "Connect an AI first.",
        ),
      "connection hint",
    );
    assert.equal(view.calls.length, 0);
  });
}
test("step two offers the same typed language flow and later steps keep progress", async (t) => {
  const view = await open(t, base, "en", true);
  await view.button("Create language pack");
  const w = view.doc.defaultView;
  const trigger = await view.find(
    () => view.doc.querySelector('[role="combobox"]'),
    "language list",
  );
  trigger.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const option = await view.find(
    () =>
      Array.from(view.doc.querySelectorAll('[role="option"]')).find(
        (el: Element) => el.textContent === "Enter manually",
      ),
    "typed language option",
  );
  option.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await view.field("Language name", "Esperanto");
  await view.click("Create language pack");
  await view.find(() => view.calls.some(([name]) => name === "start_language_pack"), "start");
  const start = view.calls.find(([name]) => name === "start_language_pack");
  assert.deepEqual(JSON.parse(JSON.stringify(start?.[1])), {
    request: { mode: "create", code: "", name: "Esperanto" },
  });
  view.update({ ...base, job: task });
  await view.find(() => view.doc.body.textContent.includes("60 / 120"), "guide progress");
  await view.click("English");
  await view.find(
    () =>
      view.doc.body.textContent.includes("60 / 120") && !view.doc.querySelector(".guide-languages"),
    "later step progress",
  );
});

test("the language select is the same small size as the buttons beside it", async (t) => {
  const view = await open(t, base);
  const select = await view.find(
    () => view.doc.querySelector('[aria-label="Choose a language"]'),
    "language select",
  );
  assert.ok(select.classList.contains("select-small"));
  assert.equal(select.classList.contains("select-compact"), false);
});
