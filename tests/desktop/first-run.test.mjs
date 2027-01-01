import assert from "node:assert/strict";
import test from "node:test";
import { openApp } from "./app.mjs";

const installedEngines = () => ({
  nodeFound: true,
  claude: { installed: true, subscription: false },
  codex: { installed: true, subscription: false },
  gemini: { installed: true, subscription: false },
});

async function send(view, text) {
  const box = await view.find(() => view.doc.querySelector("textarea"), "composer");
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value").set;
  setter.call(box, text);
  box.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  await view.click("요청 보내기");
}

test("first run walks the connection guide on an empty profile and keeps only the chosen settings after reopening", async (t) => {
  const app = await openApp(t, { commands: { engines_status: installedEngines } });
  let view = app.view;
  const guide = await view.find(() => view.doc.querySelector(".connection-guide"), "guide");
  await view.click("Codex");
  await view.click("한국어");
  const stepTitle = () => guide.querySelector(".guide-step-title")?.textContent;
  await view.find(() => stepTitle() === "크롬 연결 (선택)", "optional Chrome step");
  await view.click("건너뛰기");
  await view.find(() => stepTitle() === "Git 프로필 (선택)", "optional Git step");
  await view.click("나중에 연결");
  await view.find(() => !view.doc.querySelector(".connection-guide"), "guide finished");
  await send(view, "다크 모드로 바꿔줘");
  await view.find(() => view.doc.body.textContent.includes("이렇게 바꿀까요?"), "confirmation");
  await view.click("적용");
  await view.find(
    async () =>
      (await app.backend.invoke("read_profile_section", { section: "preferences" }))?.theme ===
      "dark",
    "the confirmed preference is saved",
  );
  view = await app.restart();
  await view.find(
    () => view.doc.body.textContent.includes("프로젝트를 연결해 주세요"),
    "empty Today after reopen",
  );
  assert.ok(!view.doc.querySelector(".connection-guide"), "the finished guide stays closed");
  await view.find(() => view.doc.documentElement.classList.contains("dark"), "dark theme kept");
  assert.match(view.doc.body.textContent, /0개 프로젝트/);
  const index = await app.backend.invoke("workspace_query", {
    request: { kind: "rendererIndex" },
    summary: true,
  });
  assert.deepEqual(index.rows.projects, []);
  assert.deepEqual(index.rows.sessions, []);
  assert.deepEqual(index.rows.bots ?? [], []);
  const preferences = await app.backend.invoke("read_profile_section", { section: "preferences" });
  assert.equal(preferences.theme, "dark");
  const onboarding = await app.backend.invoke("read_profile_section", { section: "onboarding" });
  assert.deepEqual(onboarding, {
    runner: "codex",
    language: "ko",
    guideFinished: true,
    chrome: {},
  });
  const directory = await app.backend.invoke("read_profile_section", { section: "organizations" });
  assert.deepEqual(directory?.accounts ?? [], []);
  assert.deepEqual(directory?.git?.profiles ?? [], []);
});
