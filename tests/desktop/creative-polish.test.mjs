import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openApp } from "./app.mjs";

const ready = { installed: true, subscription: true };
const preferences = {
  tierRunners: { polish: "gemini", light: "codex" },
  tiers: {
    polish: { gemini: { model: "gemini-4-hydrogen", effort: "low" } },
    light: { codex: { model: "gpt-6-luna", effort: "low" } },
  },
};
const ORIGINAL = "수요일 오후에 글에 대한 검토를 진행합니다.";
const HUMANIZED = "이 글 자연스럽게 다듬어 줘";
const PLAIN = "이 글 문장만 다듬어 줘";
const lines = async (app, file) =>
  (await readFile(join(app.root, file), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const ledger = (app) => lines(app, "fixture-polish-calls.jsonl");
const polishResults = async (app) =>
  (await lines(app, "fixture-runner-tool-results.jsonl")).filter(
    (entry) => entry.action === "polish_text",
  );

async function send(view, text) {
  const box = await view.find(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]'),
    "composer",
  );
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value").set;
  setter.call(box, text);
  box.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  await view.click("요청 보내기");
}

test("asked in chat, polish_text polishes once with the AI and model of the tier table's polish row and names the model used", async (t) => {
  const app = await openApp(t, { language: "ko", visible: true, sections: { preferences } });
  await writeFile(
    join(app.root, "fixture-engines.json"),
    JSON.stringify({ nodeFound: true, claude: ready, codex: ready, gemini: ready }),
  );
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      [HUMANIZED]: [{ action: "polish_text", args: { text: ORIGINAL, humanize: true } }],
      [PLAIN]: [{ action: "polish_text", args: { text: ORIGINAL } }],
    }),
  );
  const { view } = app;
  await view.click("오늘");
  await send(view, HUMANIZED);
  const [first] = await view.find(async () => {
    const found = await polishResults(app);
    return found.length ? found : null;
  }, "the polish_text result");
  assert.deepEqual(
    [first.result.text, first.result.runner, first.result.model, first.result.humanize],
    ["수요일 오후에 글을 살펴봅니다.", "gemini", "gemini-4-hydrogen-0815", true],
  );
  const calls = await ledger(app);
  assert.equal(calls.length, 1);
  assert.deepEqual(
    [calls[0].runner, calls[0].model, calls[0].effort, calls[0].tools],
    ["gemini", "gemini-4-hydrogen", "low", false],
  );
  assert.match(calls[0].prompt, /Edit the text in the language it is written in\./);
  assert.match(calls[0].prompt, /Turn noun-heavy phrases into verbs/);
  assert.ok(calls[0].prompt.endsWith(`\n\n${ORIGINAL}`));

  await send(view, PLAIN);
  const next = await view.find(async () => {
    const recorded = await ledger(app);
    return recorded.length >= 2 ? recorded : null;
  }, "second polish call");
  assert.doesNotMatch(next[1].prompt, /noun-heavy/);
  const results = await polishResults(app);
  assert.equal(results.length, 2);
  assert.equal(results[1].result.humanize, false);
  assert.ok(!view.doc.getElementById("workbench-panel")?.textContent.includes("윤문"));
});
