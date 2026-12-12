import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const gemini = {
  id: "b7c1d2e3-0000-4000-8000-000000000003",
  label: "Writing key",
  owner: "personal",
  scope: ["personal"],
  service: "gemini",
  kind: "api-key",
  connectionKind: "api-key",
  secretRef: "b7c1d2e3-1111-4000-8000-000000000003",
  needsReconnect: false,
};
const organizations = {
  organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
  current: "personal",
  accounts: [gemini],
  defaults: [],
  connectorBindings: [],
};
const ledger = async (app) =>
  (await readFile(join(app.root, "fixture-generation-calls.jsonl"), "utf8").catch(() => ""))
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

test("the polish panel sends the original with the chosen Gemini account and the humanizer option, shows only the edited text", async (t) => {
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  await app.backend.invoke("store_key", { id: gemini.secretRef, value: "synthetic-gemini" });
  const { view } = app;
  const h = await openPolish(view);
  await view.find(
    () =>
      view.doc.querySelector('[role="combobox"][aria-label="윤문에 사용할 계정"]')?.textContent ===
      "Writing key · personal",
    "Gemini account selected",
  );
  const source = await view.find(
    () => view.doc.querySelector('textarea[aria-label="윤문 원문"]'),
    "original",
  );
  h.type(source, "수요일 오후에 글에 대한 검토를 진행합니다.");
  const box = h.byText("label", "AI 휴머니저 적용");
  box.querySelector('[role="checkbox"]').click();
  await view.find(
    () => box.querySelector('[role="checkbox"]').getAttribute("aria-checked") === "true",
    "humanizer on",
  );
  assert.deepEqual(await ledger(app), [], "nothing is sent before the button");
  await view.click("Flash로 윤문");
  await view.find(
    () =>
      view.doc.body.textContent.includes(
        "이 조직에 Gemini 글 다듬기 커넥터를 추천 목록에서 설치해 주세요.",
      ),
    "missing connector guidance",
  );
  assert.deepEqual(await ledger(app), []);
  const manifest = {
    schemaVersion: 1,
    packageId: "fixture-polish",
    name: "Review text",
    version: "1.0.0",
    kind: "connector",
    provider: "geminiText",
    baseUrl: "https://generativelanguage.googleapis.com",
    requiresAuth: true,
    auth: { header: "x-goog-api-key" },
    actions: [
      {
        id: "polish",
        title: "Edit",
        operation: "create",
        path: "/v1beta/models/gemini-3.8-flash:generateContent",
      },
    ],
  };
  await app.backend.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "git:https://example.invalid/registry",
      context: { organization: "personal" },
      bundle: { manifest, files: {} },
    },
  });
  await view.click("Flash로 윤문");
  const result = await view.find(
    () => view.doc.querySelector('textarea[aria-label="윤문 결과"]'),
    "edited text",
  );
  assert.equal(result.value, "수요일 오후에 글을 살펴봅니다.");
  assert.match(view.doc.body.textContent, /gemini-3\.8-flash · 53 tokens/);
  const calls = await ledger(app);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].path, "/v1beta/models/gemini-3.8-flash:generateContent");
  assert.equal(calls[0].account, gemini.secretRef);
  assert.equal(
    calls[0].body.contents[0].parts[0].text,
    "수요일 오후에 글에 대한 검토를 진행합니다.",
  );
  assert.match(calls[0].body.systemInstruction.parts[0].text, /명사형 표현을 동사로 풀고/);
  h.type(source, "두 번째 원문입니다.");
  box.querySelector('[role="checkbox"]').click();
  await view.find(
    () => box.querySelector('[role="checkbox"]').getAttribute("aria-checked") === "false",
    "humanizer off",
  );
  await view.click("Flash로 윤문");
  let nextCalls = [];
  for (let i = 0; i < 100 && nextCalls.length < 2; i++) {
    nextCalls = await ledger(app).catch(() => nextCalls);
    if (nextCalls.length >= 2) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const plain = nextCalls[1];
  assert.ok(plain, "second polish ledger call recorded");
  assert.doesNotMatch(plain.body.systemInstruction.parts[0].text, /명사형/);
  assert.deepEqual(
    app.errors.filter(([command]) => ["artifact_library", "run_artifact_action"].includes(command)),
    [],
  );
});
