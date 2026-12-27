import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const ready = { installed: true, subscription: true };
const preferences = {
  tierRunners: { polish: "gemini", light: "codex" },
  tiers: {
    polish: { gemini: { model: "gemini-4-hydrogen", effort: "low" } },
    light: { codex: { model: "gpt-6-luna", effort: "low" } },
  },
};
const ledger = async (app) =>
  (await readFile(join(app.root, "fixture-polish-calls.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .slice(0, -1)
    .filter(Boolean)
    .map((line) => JSON.parse(line));

async function openPolish(view) {
  const h = ui(view);
  await view.click("오늘");
  const composer = await view.find(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]'),
    "composer",
  );
  h.type(composer, "/polish");
  await view.click("요청 보내기");
  await view.find(() => h.tabs().includes("윤문"), "polish panel");
  return h;
}

test("the polish panel shows the AI and model of the tier table's polish row, polishes once with them and names the model used", async (t) => {
  const app = await openApp(t, { language: "ko", sections: { preferences } });
  await writeFile(
    join(app.root, "fixture-engines.json"),
    JSON.stringify({ nodeFound: true, claude: ready, codex: ready, gemini: ready }),
  );
  const { view } = app;
  const h = await openPolish(view);
  const panel = () => h.activeBody();
  await view.find(
    () => panel()?.textContent.includes("모델: Gemini 4 Hydrogen · 등급표의 윤문"),
    "next model from the polish row",
  );
  assert.ok(!panel().querySelector('[role="combobox"]'), "no account to choose");
  assert.doesNotMatch(panel().textContent, /Vault|API 키|Flash/);
  const source = await view.find(
    () => panel().querySelector('textarea[aria-label="윤문 원문"]'),
    "original",
  );
  h.type(source, "수요일 오후에 글에 대한 검토를 진행합니다.");
  const box = h.byText("label", "AI 휴머니저 적용", panel());
  box.querySelector('[role="checkbox"]').click();
  await view.find(
    () => box.querySelector('[role="checkbox"]').getAttribute("aria-checked") === "true",
    "humanizer on",
  );
  assert.deepEqual(await ledger(app), [], "nothing is sent before the button");
  await view.click("윤문하기");
  const result = await view.find(
    () => panel().querySelector('textarea[aria-label="윤문 결과"]'),
    "edited text",
  );
  assert.equal(result.value, "수요일 오후에 글을 살펴봅니다.");
  assert.match(panel().textContent, /사용한 모델: Gemini 4 Hydrogen 0815/);
  const calls = await ledger(app);
  assert.equal(calls.length, 1);
  assert.deepEqual(
    [calls[0].runner, calls[0].model, calls[0].effort, calls[0].tools],
    ["gemini", "gemini-4-hydrogen", "low", false],
  );
  assert.match(calls[0].prompt, /Edit the text in the language it is written in\./);
  assert.match(calls[0].prompt, /Turn noun-heavy phrases into verbs/);
  assert.ok(calls[0].prompt.endsWith("\n\n수요일 오후에 글에 대한 검토를 진행합니다."));

  box.querySelector('[role="checkbox"]').click();
  await view.find(
    () => box.querySelector('[role="checkbox"]').getAttribute("aria-checked") === "false",
    "humanizer off",
  );
  await view.click("윤문하기");
  const next = await view.find(async () => {
    const recorded = await ledger(app);
    return recorded.length >= 2 ? recorded : null;
  }, "second polish call");
  assert.doesNotMatch(next[1].prompt, /noun-heavy/);
  assert.deepEqual(
    app.errors.filter(([command]) => command.startsWith("polish_")),
    [],
  );

  await view.click("등급표에서 바꾸기");
  await view.find(
    () => view.doc.querySelector('[aria-label="윤문 우선 AI"]')?.textContent === "Gemini",
    "the tier table with its polish row",
  );
});
