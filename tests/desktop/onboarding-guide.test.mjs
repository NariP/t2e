import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { conversationApp, dom, projectWith, until } from "./conversation-helpers.mjs";

const runnerCalls = /^(workspace_run|today_dialogue|bot_flow|fixture_bot_turn)$/;
const plain = (value) => JSON.parse(JSON.stringify(value));
const installedEngines = () => ({
  nodeFound: true,
  claude: { installed: true, subscription: false },
  codex: { installed: true, subscription: false },
  gemini: { installed: true, subscription: false },
});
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
  const nodeNotice = "Install Node.js 24.22.0 or later.";
  const app = await openApp(t, {
    commands: { engines_status: () => ({ ...installedEngines(), nodeNotice }) },
  });
  const view = app.view;
  const dialog = await guideDialog(view);
  await view.find(() => dialog.textContent.includes("Codex"), "runner choices");
  assert.ok(dialog.textContent.includes(nodeNotice));
  assert.equal(dialog.getAttribute("lang"), "en");
  assert.match(dialog.textContent, /T2E connection guide/);
  assert.match(dialog.textContent, /Which AI subscription would you like to connect on this Mac\?/);
  for (const label of ["Claude Code", "Codex", "Gemini (Antigravity)", "Close"])
    await view.button(label);
  assert.ok(!dialog.querySelector('[data-slot="card"]'));
  assert.ok(!dialog.querySelector("form"));
  assert.ok(view.doc.activeElement !== dialog.querySelector('[data-slot="dialog-close"]'));
  assert.ok(!dialog.textContent.includes("한국어"), "language waits for the AI connection");
  assert.equal(dialog.querySelectorAll(".guide-progress-segment").length, 4);
  assert.equal(dialog.querySelector(".guide-step-title")?.textContent, "Connect AI");
  assert.equal(dialog.querySelector(".guide-actions button")?.textContent, "Continue");
  assert.equal(dialog.querySelector(".guide-actions button").disabled, true);
  await view.click("Codex");
  await view.find(
    () => dialog.querySelector(".guide-step-title")?.textContent === "Display language",
    "language step after the AI connects",
  );
  assert.match(dialog.textContent, /Choose your display language\./);
  assert.doesNotMatch(dialog.textContent, /Codex connected/);
  await view.click("한국어");
  await view.find(() => dialog.textContent.includes("티투이 연결 가이드"), "Korean guide");
  assert.equal(dialog.getAttribute("lang"), "ko");
  for (const label of ["닫기", "건너뛰기"]) await view.button(label);
  assert.doesNotMatch(dialog.textContent, /Codex 연결됨/);
  assert.ok(!dialog.querySelector("form"));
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
  const app = await openApp(t, { commands: { engines_status: installedEngines } });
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
  await view.find(() => dialog.textContent.includes("Personal"), "profile rows");
  assert.ok(!dialog.querySelector('[data-slot="card"]'));
  const profileRows = [...dialog.querySelectorAll("li")];
  assert.equal(profileRows.length, 2);
  profileRows
    .find((row) => row.textContent.includes("Work"))
    .querySelector("button")
    .click();
  await view.find(
    () => dialog.textContent.includes("Work의 티투이 확장에 이 코드를 넣으세요."),
    "pairing code prompt",
  );
  const code = [...dialog.querySelectorAll("output")]
    .map((node) => node.textContent.trim())
    .find((text) => /^[A-Za-z0-9_-]{8,}$/.test(text));
  assert.ok(code);
  await view.click("확장 설치 방법");
  assert.match(
    (await view.find(() => dialog.querySelector("[data-install-guide]"), "install guide"))
      .textContent,
    /경로가 \.zip 파일이면 앱 밖으로 복사한 뒤 압축을 푸세요\./,
  );
  assert.ok(
    ![...dialog.querySelectorAll("button")].some((b) => b.textContent.trim() === "연결 확인"),
  );
  const started = app.backend.calls.filter((call) => call.command === "chrome_pair_start");
  assert.deepEqual(JSON.parse(JSON.stringify(started.map((call) => call.args))), [
    { organizationId: "personal", profileId: "Profile 1" },
  ]);
  assert.equal((await app.backend.invoke("fixture_extension_pair", { code })).ok, true);
  await view.find(
    () => dialog.querySelector('li [data-state="paired"]')?.textContent.includes("Work"),
    "the app notices the pairing by itself",
  );
  assert.ok(dialog.querySelector('li [data-state="paired"] [aria-label="연결됨"]'));
  await view.click("계속하기");
  await view.button("GitHub로 로그인 (gh)");
  assert.equal(dialog.querySelector(".guide-step-title").textContent, "Git 프로필 (선택)");
  assert.ok(!dialog.querySelector('[data-slot="card"]'));
  await view.click("작성자 추가");
  await view.field("작성자 이름", "Team Author");
  await view.field("이메일", "team@example.test");
  const stepTitle = () => dialog.querySelector(".guide-step-title").textContent;
  await view.click("이전");
  await view.find(() => stepTitle() === "크롬 연결 (선택)", "back on the Chrome step");
  await view.click("계속하기");
  await view.find(() => stepTitle() === "Git 프로필 (선택)", "Git step again");
  const typed = (label) =>
    [...dialog.querySelectorAll("label")].find(
      (node) => node.firstChild?.textContent.trim() === label,
    )?.control?.value;
  await view.find(() => typed("작성자 이름") === "Team Author", "author name kept after Back");
  assert.equal(typed("이메일"), "team@example.test");
  await view.click("저장");
  await view.button("지금 바로 시작하기");
  const directory = await app.backend.invoke("read_profile_section", { section: "organizations" });
  assert.equal(directory.git.profiles[0].email, "team@example.test");
  assert.deepEqual(directory.git.bindings, [
    { org: "personal", repository: null, profile: directory.git.profiles[0].id },
  ]);
  await view.click("지금 바로 시작하기");
  await view.find(() => !view.doc.querySelector(".connection-guide"), "guide closes after Git");
  await view.find(
    () =>
      [...view.doc.querySelectorAll("[data-sonner-toast]")].some((toast) =>
        toast.textContent.includes("연결 가이드를 마쳤어요."),
      ),
    "completion toast",
  );
  await view.find(
    () => view.doc.querySelector('.provider-profile-trigger[aria-label="실행기: Codex"]'),
    "the runner connected in the guide is preselected in the Today composer",
  );
  assert.deepEqual(await app.backend.invoke("read_profile_section", { section: "onboarding" }), {
    runner: "codex",
    language: "ko",
    guideFinished: true,
    chrome: { personal: [{ id: "Profile 1", name: "Work" }] },
  });
  await view.click("프로젝트");
  await view.click("브라우저");
  await view.click("Chrome 프로필 연결");
  const picker = await view.find(
    () =>
      [...view.doc.querySelectorAll('[role="dialog"]')].find((node) => node.querySelector("li")),
    "paired profile row",
  );
  const rows = [...picker.querySelectorAll("li")].map((row) => row.textContent);
  assert.equal(rows.length, 1);
  assert.match(rows[0], /^Work/);
  assert.equal(
    await app.backend.invoke("chrome_pair_status", {
      organizationId: "personal",
      profileId: "Default",
    }),
    "disconnected",
  );
});

test("deferring Chrome and Git finishes the guide; the browser screen and the guide chat open the same picker and a cancelled profile stays unpaired", async (t) => {
  const app = await openApp(t, { visible: true, commands: { engines_status: installedEngines } });
  await chromeFolder(app.root);
  const view = app.view;
  const dialog = await guideDialog(view);
  await view.click("Claude Code");
  await view.click("한국어");
  await view.click("건너뛰기");
  await view.button("GitHub로 로그인 (gh)");
  assert.equal(
    (await app.backend.invoke("read_profile_section", { section: "onboarding" })).guideFinished,
    false,
  );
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
  const choices = (root) => [...root.querySelectorAll("li")].map((row) => row.textContent.trim());
  await view.find(() => choices(browserPicker).length === 2, "candidates");
  assert.deepEqual(choices(browserPicker), ["Personal", "Work"]);
  assert.doesNotMatch(browserPicker.textContent, /연결된 Chrome 프로필이 없어요\./);
  await view.click("닫기");
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      "크롬 프로필 연결해줘": [{ action: "open_panel", args: { panel: "chrome" } }],
    }),
  );
  await view.click("오늘");
  const composer = await view.find(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]:not(:disabled)'),
    "Today composer",
  );
  ui(view).type(composer, "크롬 프로필 연결해줘");
  await view.click("요청 보내기");
  const panel = await view.find(() => {
    const node = view.doc.getElementById("workbench-panel");
    return node?.textContent.includes("기존 Chrome 연결") ? node : null;
  }, "chrome workbench panel");
  const openBtn = await view.find(
    () =>
      [...panel.querySelectorAll("button")].find(
        (b) => b.textContent.trim() === "Chrome 프로필 연결" && !b.disabled,
      ),
    "workbench chrome connect button",
  );
  openBtn.click();
  await view.find(() => choices(panel).length === 2, "chat picker");
  assert.deepEqual(choices(panel), ["Personal", "Work"]);
  assert.deepEqual(
    (await app.backend.invoke("read_profile_section", { section: "onboarding" })).chrome,
    {},
  );
  for (const id of ["Default", "Profile 1"])
    assert.equal(
      await app.backend.invoke("chrome_pair_status", { organizationId: "personal", profileId: id }),
      "disconnected",
    );
  assert.ok(!app.backend.calls.some((call) => call.command === "chrome_pair_start"));
});

test("in-app sign-in shows profile status, waits for Continue when already signed in, supports waiting_browser cancel, and reveals code input only on needs_code", async (t) => {
  const cancelled = [];
  const submitted = [];
  let mode = "instant";
  const app = await openApp(t, {
    commands: {
      engines_status: () => ({
        nodeFound: true,
        claude: { installed: true, subscription: true, accountHint: "casey@example.test" },
        codex: { installed: true, subscription: false },
        gemini: { installed: false, subscription: false },
      }),
      onboarding_login_start: ({ runner }) => {
        if (mode === "instant") return { id: null, state: "succeeded" };
        if (mode === "browser") return { id: "login-browser", state: "starting" };
        return { id: `login-code-${runner}`, state: "starting" };
      },
      onboarding_login_cancel: (args) => {
        cancelled.push(args);
        return null;
      },
      onboarding_login_submit_code: (args) => {
        submitted.push(args);
        return null;
      },
    },
  });
  const view = app.view;
  const dialog = await guideDialog(view);
  await view.find(() => dialog.textContent.includes("Signed in"), "signed-in badge");
  const claudeBtn = [...dialog.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === "Claude Code",
  );
  assert.equal(
    claudeBtn.querySelector(".guide-provider-account .sr-only")?.textContent,
    "Signed in",
  );
  assert.equal(claudeBtn.querySelector(".guide-provider-email").textContent, "casey@example.test");
  assert.doesNotMatch(dialog.textContent, /Continue with Claude Code/);

  mode = "browser";
  const signingIn = () =>
    [...dialog.querySelectorAll(".guide-provider-status")].some(
      (node) => node.textContent === "Signing in",
    );
  await view.click("Codex");
  await view.find(signingIn, "login progress");
  assert.ok(!dialog.querySelector(".guide-login-progress"));
  assert.equal(dialog.querySelector(".guide-actions button").disabled, true);
  assert.ok(!dialog.querySelector("form"), "code input hidden before needs_code");
  view.emit("t2e:onboarding-login", {
    id: "login-browser",
    runner: "codex",
    state: "waiting_browser",
    url: "https://auth.example.invalid/login",
  });
  await view.find(
    () =>
      dialog.textContent.includes("Finish signing in in your browser to go to the next step.") &&
      [...dialog.querySelectorAll("button")].some(
        (b) => b.textContent.trim() === "Open the link again",
      ),
    "waiting_browser with link",
  );
  assert.ok(!dialog.querySelector("form"));
  await view.click("Cancel");
  await view.find(() => !signingIn(), "cancelled login clears");
  assert.deepEqual(plain(cancelled), [{ id: "login-browser" }]);

  mode = "code";
  await view.click("Codex");
  await view.find(signingIn, "code session starting");
  view.emit("t2e:onboarding-login", {
    id: "login-code-codex",
    runner: "codex",
    state: "needs_code",
  });
  const field = await view.find(
    () => dialog.querySelector('form input[aria-label="Authorization code"]'),
    "code input revealed",
  );
  assert.equal(field.placeholder, "Authorization code shown in your browser");
  ui(view).type(field, "code-999");
  assert.ok(![...dialog.querySelectorAll("button")].some((b) => b.textContent.trim() === "Submit"));
  await view.click("Continue");
  await view.find(() => submitted.length === 1, "submit command sent");
  assert.deepEqual(plain(submitted), [{ id: "login-code-codex", code: "code-999" }]);
  view.emit("t2e:onboarding-login", {
    id: "login-code-codex",
    runner: "codex",
    state: "succeeded",
  });
  await view.find(
    () => dialog.querySelector(".guide-step-title")?.textContent === "Display language",
    "codex connected after code",
  );

  const app2 = await openApp(t, {
    commands: {
      engines_status: () => ({
        nodeFound: true,
        claude: { installed: true, subscription: true, accountHint: "casey@example.test" },
        codex: { installed: true, subscription: false },
        gemini: { installed: false, subscription: false },
      }),
      onboarding_login_start: () => ({ id: null, state: "succeeded" }),
    },
  });
  const dialog2 = await guideDialog(app2.view);
  await app2.view.find(() => dialog2.textContent.includes("Signed in"), "signed-in badge 2");
  await app2.view.click("Claude Code");
  assert.equal(
    dialog2.querySelector('.guide-providers [aria-pressed="true"]')?.getAttribute("aria-label"),
    "Claude Code",
  );
  assert.equal(dialog2.querySelector(".guide-step-title")?.textContent, "Connect AI");
  await app2.view.click("Continue");
  await app2.view.find(
    () => dialog2.querySelector(".guide-step-title")?.textContent === "Display language",
    "instant connect without progress UI",
  );
  assert.equal(
    (await app2.backend.invoke("read_profile_section", { section: "onboarding" })).runner,
    "claude",
  );
});

test("a project's new chat starts on the runner connected in the guide", async (t) => {
  const app = await conversationApp(t, {
    onboarding: { runner: "codex", language: "ko", guideFinished: true },
  });
  await projectWith(app);
  const view = await app.restart();
  const h = dom(view);
  const shown = () =>
    h
      .all(".desk-pane button")
      .map((button) => button.getAttribute("aria-label") ?? "")
      .filter((label) => label.startsWith("실행기 선택"));
  await h.openProjects();
  await h.click("sample-app");
  await until(() => shown().join() === "실행기 선택: Codex", "a fresh tab starts on Codex");
  await h.chooseRunner("Claude Code");
  (
    await until(
      () => view.doc.querySelector('button[aria-label="sample-app 새 대화"]'),
      "new chat button",
    )
  ).click();
  await until(() => shown().length === 2, "a second chat next to the first");
  assert.deepEqual(
    shown().toSorted(),
    ["실행기 선택: Claude Code", "실행기 선택: Codex"],
    "the first chat keeps the runner picked by hand and the new chat starts on Codex",
  );
});
