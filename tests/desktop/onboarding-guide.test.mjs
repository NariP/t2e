import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openApp } from "./app.mjs";

const runnerCalls = /^(workspace_run|today_dialogue|skill_delivery|bot_flow|fixture_bot_turn)$/;
const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const guideDialog = (view) =>
  view.find(() => view.doc.querySelector('[role="dialog"].connection-guide'), "connection guide");

async function chromeFolder(root) {
  const folder = join(root, "chrome");
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "Local State"),
    JSON.stringify({
      profile: {
        info_cache: { Default: { name: "Personal" }, "Profile 1": { name: "Work" } },
      },
    }),
  );
}

test("a new install starts the guide in English, offers language only after the AI connects and applies built-in Korean without an AI call", async (t) => {
  const app = await openApp(t);
  const view = app.view;
  const dialog = await guideDialog(view);
  await view.find(() => dialog.textContent.includes("Codex"), "runner choices");
  assert.equal(dialog.getAttribute("lang"), "en");
  assert.match(dialog.textContent, /T2E connection guide/);
  assert.match(dialog.textContent, /Which AI subscription would you like to connect on this Mac\?/);
  for (const label of ["Claude Code", "Codex", "Gemini (Antigravity)", "Close"])
    await view.button(label);
  assert.match(dialog.querySelector('form button[type="submit"]').textContent, /^Send$/);
  assert.equal(dialog.querySelector("input").placeholder, "Connect Codex");
  assert.ok(!dialog.textContent.includes("한국어"), "language waits for the AI connection");
  await view.click("Codex");
  await view.find(() => dialog.textContent.includes("Codex connected"), "connected runner");
  assert.match(dialog.textContent, /Choose your display language\./);
  await view.click("한국어");
  await view.find(() => dialog.textContent.includes("티투이 연결 가이드"), "Korean guide");
  assert.equal(dialog.getAttribute("lang"), "ko");
  for (const label of ["닫기", "나중에 연결"]) await view.button(label);
  assert.match(dialog.querySelector('form button[type="submit"]').textContent, /^보내기$/);
  assert.match(dialog.textContent, /Codex 연결됨/);
  assert.equal(dialog.querySelector("input").placeholder, "크롬 프로필 연결해줘");
  assert.deepEqual(await app.backend.invoke("read_profile_section", { section: "onboarding" }), {
    runner: "codex",
    language: "ko",
    guideFinished: false,
    chrome: {},
  });
  assert.deepEqual(
    app.backend.calls.filter((call) => runnerCalls.test(call.command)),
    [],
    "choosing a built-in language calls no AI",
  );
  const reopened = await app.restart();
  const again = await guideDialog(reopened);
  await reopened.find(
    () => again.textContent.includes("티투이 연결 가이드"),
    "Korean after restart",
  );
  assert.ok(!again.textContent.includes("Choose your display language"));
});

test("the guide continues in the same dialog after the AI connects; choosing the work Chrome profile pairs exactly that profile", async (t) => {
  const app = await openApp(t);
  await chromeFolder(app.root);
  const view = app.view;
  const dialog = await guideDialog(view);
  await view.click("Codex");
  await view.find(() => dialog.textContent.includes("Choose your display language"), "language");
  assert.ok(view.doc.contains(dialog), "the same guide stays open after the AI connects");
  await view.click("한국어");
  await view.find(
    () => dialog.textContent.includes("연결된 Chrome 프로필이 없어요."),
    "zero profiles",
  );
  assert.ok(
    !app.backend.calls.some((call) => call.command === "chrome_pair_start"),
    "nothing pairs before the user chooses",
  );
  await view.click("Chrome 프로필 연결");
  await view.button("Personal");
  await view.click("Work");
  await view.find(
    () => dialog.textContent.includes("Work에서 티투이 확장을 열고 코드를 입력하세요"),
    "pairing code prompt",
  );
  const code = [...dialog.querySelectorAll("output")]
    .map((node) => node.textContent.trim())
    .find((text) => /^[A-Za-z0-9_-]{8,}$/.test(text));
  assert.ok(code);
  const started = app.backend.calls.filter((call) => call.command === "chrome_pair_start");
  assert.deepEqual(JSON.parse(JSON.stringify(started.map((call) => call.args))), [
    { organizationId: "personal", profileId: "Profile 1" },
  ]);
  assert.equal((await app.backend.invoke("fixture_extension_pair", { code })).ok, true);
  let status;
  for (let i = 0; i < 500 && status !== "paired"; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, 20));
    status = await app.backend.invoke("chrome_pair_status", {
      organizationId: "personal",
      profileId: "Profile 1",
    });
  }
  assert.equal(status, "paired");
  await view.click("연결 확인");
  for (let i = 0; ; i++)
    try {
      await view.find(
        () => [...dialog.querySelectorAll("li")].some((row) => row.textContent.includes("Work")),
        "paired profile row",
      );
      break;
    } catch (error) {
      if (i === 10) throw error;
    }
  const rows = [...dialog.querySelectorAll("li")].map((row) => row.textContent);
  assert.equal(rows.length, 1);
  assert.match(rows[0], /^Work/);
  let saved;
  for (let i = 0; i < 200 && saved?.guideFinished !== true; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, 10));
    saved = await app.backend.invoke("read_profile_section", { section: "onboarding" });
  }
  assert.equal(saved.guideFinished, true);
  assert.deepEqual(saved.chrome, { personal: [{ id: "Profile 1", name: "Work" }] });
  assert.equal(
    await app.backend.invoke("chrome_pair_status", {
      organizationId: "personal",
      profileId: "Default",
    }),
    "disconnected",
  );
});

test("deferring Chrome finishes the guide; the browser screen and the guide chat open the same picker and a cancelled profile stays unpaired", async (t) => {
  const app = await openApp(t);
  await chromeFolder(app.root);
  const view = app.view;
  const dialog = await guideDialog(view);
  await view.click("Claude Code");
  await view.click("한국어");
  await view.click("나중에 연결");
  await view.find(
    () => !view.doc.querySelector(".connection-guide"),
    "guide closes after finishing",
  );
  assert.equal(
    (await app.backend.invoke("read_profile_section", { section: "onboarding" })).guideFinished,
    true,
  );
  assert.ok(!view.doc.contains(dialog));
  await view.click("프로젝트");
  await view.click("브라우저");
  await view.click("Chrome 프로필 연결");
  const browserPicker = await view.find(
    () =>
      [...view.doc.querySelectorAll('[role="dialog"]')].find((node) =>
        node.textContent.includes("연결된 Chrome 프로필이 없어요."),
      ),
    "browser picker",
  );
  const start = [...browserPicker.querySelectorAll("button")].find(
    (node) => node.textContent.trim() === "Chrome 프로필 연결",
  );
  start.click();
  await view.find(
    () => browserPicker.textContent.includes("연결할 Chrome 프로필을 고르세요."),
    "candidates",
  );
  const browserChoices = [...browserPicker.querySelectorAll("button")].map((b) =>
    b.textContent.trim(),
  );
  assert.ok(browserChoices.includes("Personal") && browserChoices.includes("Work"));
  [...browserPicker.querySelectorAll("button")]
    .find((b) => b.textContent.trim() === "취소")
    .click();
  await view.find(
    () => !browserPicker.textContent.includes("연결할 Chrome 프로필을 고르세요."),
    "cancelled",
  );
  assert.match(browserPicker.textContent, /연결된 Chrome 프로필이 없어요\./);
  await view.click("Close");
  view.doc.defaultView.dispatchEvent(new view.doc.defaultView.CustomEvent("t2e:open-guide"));
  const guide = await guideDialog(view);
  await view.find(() => guide.textContent.includes("가이드를 마쳤어요"), "finished guide");
  await view.field("메시지", "크롬 프로필 연결해줘");
  await view.click("보내기");
  await view.find(
    () => guide.textContent.includes("연결할 Chrome 프로필을 고르세요."),
    "chat picker",
  );
  const chatChoices = [...guide.querySelectorAll("button")].map((b) => b.textContent.trim());
  assert.ok(chatChoices.includes("Personal") && chatChoices.includes("Work"));
  await pause(20);
  assert.ok(!app.backend.calls.some((call) => call.command === "chrome_pair_start"));
  assert.deepEqual(
    (await app.backend.invoke("read_profile_section", { section: "onboarding" })).chrome,
    {},
  );
  for (const id of ["Default", "Profile 1"])
    assert.equal(
      await app.backend.invoke("chrome_pair_status", { organizationId: "personal", profileId: id }),
      "disconnected",
    );
});
