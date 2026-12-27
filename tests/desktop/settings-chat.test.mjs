import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openApp } from "./app.mjs";

const ASK = "지금 설정 값 전부 알려줘";
const CHANGE = "설정 이렇게 바꿔줘";
const RUNNERS = ["claude", "codex", "gemini"];
const TIERS = ["lead", "design", "review", "build", "light", "polish"];
const PREFERRED = {
  lead: "codex",
  design: "gemini",
  review: "claude",
  build: "gemini",
  light: "codex",
  polish: "gemini",
};
const changes = {
  "ui.theme": "dark",
  "sidebar.collapsed": "on",
  "bot.motion": "off",
  "history.days": "90",
  "review.first": "codex",
  "review.second": "claude",
  ...Object.fromEntries(
    RUNNERS.flatMap((r) => [
      [`model.${r}`, `${r}-fixture-model`],
      [`effort.${r}`, "high"],
    ]),
  ),
  ...Object.fromEntries(
    TIERS.flatMap((t) =>
      RUNNERS.flatMap((r) => [
        [`tier.${t}.${r}.model`, `${t}-${r}-model`],
        [`tier.${t}.${r}.effort`, "low"],
      ]),
    ),
  ),
  ...Object.fromEntries(TIERS.map((t) => [`tier.${t}.preferred`, PREFERRED[t]])),
  "debug.stalls": "on",
  "privacy.enabled": "on",
  "privacy.organizations": "org-hidden",
  "privacy.bots": "bot-hidden",
  "privacy.shared": "off",
  language: "en",
  "addon.pet.window": "on",
  "remote.restore": "off",
  "sleep.during-work": "off",
  "sleep.window": "09:00-18:00",
  "jobs.stall-minutes": "45",
};

async function send(view, text) {
  const box = await view.find(() => view.doc.querySelector("textarea"), "composer");
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value").set;
  setter.call(box, text);
  box.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  const isEnglish = view.doc.documentElement.dataset.displayLanguage === "en";
  await view.click(isEnglish ? "Send request" : "요청 보내기");
}

const headings = (view, heading) =>
  [...view.doc.querySelectorAll("p")].filter((p) => p.textContent.includes(heading));
function readReported(view, heading, count, after) {
  return view.find(() => {
    const last = headings(view, heading).at(-1);
    const anchor = after && headings(view, after).at(-1);
    if (!last || (after && !anchor)) return null;
    if (anchor && !(anchor.compareDocumentPosition(last) & last.DOCUMENT_POSITION_FOLLOWING))
      return null;
    const list = last.nextElementSibling;
    const rows = {};
    for (const li of list?.querySelectorAll("li") ?? []) {
      const m = /\(([a-z][a-z0-9.-]*)\): (.*?)(?: · .*)?$/.exec(li.textContent.trim());
      if (m) rows[m[1]] = m[2].split(" → ").at(-1);
    }
    return Object.keys(rows).length >= count ? rows : null;
  }, heading);
}
async function reported(view, heading, count, after = null) {
  for (let i = 0; ; i++)
    try {
      return await readReported(view, heading, count, after);
    } catch (error) {
      if (i === 10) throw error;
    }
}

async function settingsScreen(view, label = "연결 및 설정") {
  await view.click(label);
  return view.find(() => view.doc.querySelector(".settings-panel"), "settings screen");
}
const trigger = (view, label) =>
  view.find(
    () => view.doc.querySelector(`button[aria-label="${label}"]`)?.textContent.trim(),
    label,
  );

test("settings opened from chat hides the connection guide button once setup is finished and exposes display language", async (t) => {
  const app = await openApp(t, { language: "ko", visible: true });
  const { view } = app;
  const request = "설정 열어줘";
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({ [request]: [{ action: "open_panel", args: { panel: "settings" } }] }),
  );
  await send(view, request);
  const settings = await view.find(
    () => view.doc.querySelector("#workbench-panel .settings-panel"),
    "settings opened in the conversation",
  );
  assert.ok(!view.doc.querySelector(".connection-guide"));
  assert.ok(!settings.textContent.includes("티투이 연결 가이드"));
  assert.ok(settings.textContent.includes("표시 언어"));
});

test("chat reports every user setting, changes each one, and the settings screen and a reopened app show the saved values", async (t) => {
  const app = await openApp(t, { language: "ko", visible: true });
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      [ASK]: [{ action: "settings", args: {} }],
      [CHANGE]: [
        {
          action: "settings",
          args: { changes: Object.entries(changes).map(([key, value]) => ({ key, value })) },
        },
      ],
    }),
  );
  let view = app.view;
  const keys = Object.keys(changes);
  const listed = [
    ...keys,
    "org.personal.name",
    "org.personal.color",
    "profile.claude",
    "profile.codex",
    "profile.gemini",
    "remote.enabled",
    "learning.high-score",
    "learning.low-score",
    "runs.heavy-commands",
    "runs.heavy-slots",
    "tasks.stale-hours",
    "tier-preset",
  ];
  await send(view, ASK);
  const before = await reported(view, "현재 설정", listed.length);
  assert.deepEqual(Object.keys(before).sort(), listed.sort(), "every user setting is listed once");
  assert.equal(before["ui.theme"], "light");
  assert.equal(before["bot.motion"], "on");
  assert.equal(before["history.days"], "30");
  assert.equal(before["review.first"], "claude");
  assert.equal(before["review.second"], "codex");
  assert.equal(before.language, "ko");
  assert.equal(before["addon.pet.window"], "off");
  assert.equal(before["org.personal.name"], "Personal");
  assert.equal(before["org.personal.color"], "#487b69");
  assert.equal(before["remote.enabled"], "off");
  assert.equal(before["sleep.during-work"], "on");
  assert.equal(before["sleep.window"], "off");
  assert.equal(before["jobs.stall-minutes"], "30");
  for (const tier of TIERS)
    assert.equal(before[`tier.${tier}.preferred`], "지정 안 함 (대화의 AI 그대로)", tier);

  await send(view, CHANGE);
  const after = await reported(view, "바꾼 설정", keys.length);
  for (const [key, value] of Object.entries(changes))
    assert.equal(after[key], value, `${key} is reported as changed in the conversation`);
  assert.match(view.doc.body.textContent, /light → dark · 앱 화면에 바로 반영/);
  assert.match(view.doc.body.textContent, /off → on · 바탕화면의 티투이 펫 창에 바로 반영/);
  assert.match(view.doc.body.textContent, /off → 09:00-18:00 · 1분 안에 잠자기 방지에 반영/);
  await view.find(() => view.doc.documentElement.classList.contains("dark"), "dark theme applied");

  const check = async (v) => {
    await v.find(
      () => v.doc.documentElement.dataset.displayLanguage === "en",
      "the language changed in chat is applied",
    );
    await settingsScreen(v, "Connections & Settings");
    await v.find(
      () =>
        [...v.doc.querySelectorAll('[aria-label="Theme"] button')]
          .find((el) => el.getAttribute("aria-pressed") === "true")
          ?.textContent.trim() === "Dark",
      "dark theme pressed",
    );
    assert.equal(await trigger(v, "Sidebar"), "Collapse");
    await v.find(
      () =>
        v.doc.querySelector('button[aria-label="Bot animation"]')?.dataset.state === "unchecked",
      "bot animation switch off",
    );
    assert.equal(await trigger(v, "Run record retention"), "90 days");
    await v.find(
      () =>
        v.doc.querySelector('button[aria-label="Back to normal view"]')?.dataset.state ===
        "checked",
      "hide switch on",
    );
    await v.find(
      () =>
        v.doc.querySelector('button[aria-label="Measure stutter"]')?.dataset.state === "checked",
      "debug switch on",
    );
    await v.find(
      () =>
        v.doc.querySelector('.settings-panel button[aria-label="Show on desktop"]')?.dataset
          .state === "checked",
      "pet window shown as on",
    );
    const tab = await v.find(
      () =>
        [...v.doc.querySelectorAll('[role="tab"]')].find(
          (b) => b.textContent.trim() === "AI · Profiles",
        ),
      "AI defaults tab",
    );
    tab.dispatchEvent(new v.doc.defaultView.MouseEvent("mousedown", { bubbles: true, button: 0 }));
    const runnerLabels = { claude: "Claude Code", codex: "Codex", gemini: "Gemini" };
    for (const r of RUNNERS) {
      const seg = await v.find(
        () =>
          [...v.doc.querySelectorAll('[aria-label="Choose AI runner"] [role="tab"]')].find(
            (b) => b.textContent.trim() === runnerLabels[r],
          ),
        `runner switcher ${r}`,
      );
      seg.click();
      await v.find(
        () => v.doc.querySelector(".settings-panel").textContent.includes(`${r}-fixture-model`),
        `model default for ${r}`,
      );
    }
    const tierModels = TIERS.flatMap((t) => RUNNERS.map((r) => `${t}-${r}-model`));
    await v.find(
      () =>
        tierModels.every((model) =>
          v.doc.querySelector(".settings-panel").textContent.includes(model),
        ),
      "every tier model on the AI defaults tab",
    );
    const runnerNames = { claude: "Claude Code", codex: "Codex", gemini: "Gemini" };
    const tierNames = {
      lead: "Lead",
      design: "Design",
      review: "Review",
      build: "Build",
      light: "Light",
      polish: "Polish",
    };
    for (const tier of TIERS)
      assert.equal(
        await trigger(v, `${tierNames[tier]} preferred AI`),
        runnerNames[PREFERRED[tier]],
        `${tier} preferred AI in the tier table`,
      );
    await v.click("Today");
  };
  await check(view);

  view = await app.restart();
  await view.find(() => view.doc.documentElement.classList.contains("dark"), "dark after reopen");
  await check(view);
  await send(view, ASK);
  const reopened = await reported(view, "Current settings", listed.length, "바꾼 설정");
  for (const [key, value] of Object.entries(changes))
    assert.equal(reopened[key], value, `${key} keeps its value after reopening`);

  const prefs = await app.backend.invoke("read_profile_section", { section: "preferences" });
  assert.equal(prefs.theme, "dark");
  assert.equal(prefs.botMotion, false);
  assert.equal(prefs.debug, true);
  assert.deepEqual(prefs.privacy, {
    enabled: true,
    organizations: ["org-hidden"],
    bots: ["bot-hidden"],
    shared: false,
  });
  assert.equal(prefs.tiers.review.codex.model, "review-codex-model");
  assert.deepEqual(prefs.tierRunners, PREFERRED);
  const guide = await app.backend.invoke("read_profile_section", { section: "onboarding" });
  assert.equal(guide.language, "en");
  assert.equal(guide.guideFinished, true);
  const pet = await app.backend.invoke("read_profile_section", { section: "desktop-pet" });
  assert.equal(pet.enabled, true);
  assert.deepEqual(
    app.errors.filter(([command]) =>
      /profile_section|app_data|pet_set|workspace_run|workspace_mutate/.test(command),
    ),
    [],
  );
});

test("AC-33 chat settings tool updates org name/color, shared account scope with approval, and declared add-on settings across restart", async (t) => {
  const accountId = "acc-shared-1";
  const app = await openApp(t, {
    language: "ko",
    visible: true,
    sections: {
      organizations: {
        organizations: [
          { id: "personal", name: "Personal", color: "#487b69" },
          { id: "company", name: "Company", color: "#5971a7" },
        ],
        accounts: [
          {
            id: accountId,
            owner: "personal",
            label: "Shared GitHub",
            service: "github",
            kind: "api-key",
            scope: ["personal"],
          },
        ],
        defaults: [{ org: "personal", service: "github", account: accountId }],
        connectorBindings: [],
        current: null,
      },
    },
  });
  await app.backend.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: crypto.randomUUID(),
      context: { organization: "personal", project: null },
      bundle: {
        manifest: {
          schemaVersion: 1,
          packageId: "monitor",
          name: "Monitor",
          version: "1.0.0",
          kind: "addon",
          panels: [],
          headers: [],
          scripts: [],
          settings: [
            {
              key: "mode",
              label: "Mode",
              kind: "enum",
              choices: ["fast", "deep"],
              default: "fast",
            },
            { key: "interval", label: "Interval", kind: "integer", min: 5, max: 60, default: 15 },
            { key: "enabled", label: "Enabled", kind: "boolean", default: true },
            { key: "note", label: "Note", kind: "string", default: "idle" },
          ],
        },
        files: {},
      },
    },
  });

  const SHARE_ACCOUNT = "공용 GitHub 계정 범위를 Company로 바꿔줘";
  const REMOTE_ON = "원격 연결 켜줘";
  const REMOTE_OFF = "원격 연결 꺼줘";
  const ASK_REMOTE_ON = "원격 켠 뒤 설정 값 알려줘";
  const EXTENDED_CHANGE = "조직 이름, 색상, 애드온 설정 바꿔줘";
  const ASK_UI = "UI에서 바꾼 설정 값 알려줘";
  const ASK_REOPENED = "재시작 후 설정 값 전부 알려줘";
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      [ASK]: [{ action: "settings", args: {} }],
      [ASK_UI]: [{ action: "settings", args: {} }],
      [ASK_REMOTE_ON]: [{ action: "settings", args: {} }],
      [ASK_REOPENED]: [{ action: "settings", args: {} }],
      [EXTENDED_CHANGE]: [
        {
          action: "settings",
          args: {
            changes: [
              { key: "org.personal.name", value: "Home" },
              { key: "org.personal.color", value: "#123456" },
              { key: "addon.monitor.mode", value: "deep" },
              { key: "addon.monitor.interval", value: "30" },
              { key: "addon.monitor.enabled", value: "off" },
              { key: "addon.monitor.note", value: "watching" },
            ],
          },
        },
      ],
      [SHARE_ACCOUNT]: [
        {
          action: "settings",
          args: {
            changes: [{ key: `account.${accountId}.organizations`, value: "company" }],
          },
        },
      ],
      [REMOTE_ON]: [
        {
          action: "settings",
          args: { changes: [{ key: "remote.enabled", value: "on" }] },
        },
      ],
      [REMOTE_OFF]: [
        {
          action: "settings",
          args: { changes: [{ key: "remote.enabled", value: "off" }] },
        },
      ],
    }),
  );

  let view = app.view;
  const count = 43;
  await send(view, ASK);
  const before = await reported(view, "현재 설정", count);
  assert.equal(before["org.personal.name"], "Personal");
  assert.equal(before["org.personal.color"], "#487b69");
  assert.equal(before["remote.enabled"], "off");
  assert.equal(before[`account.${accountId}.organizations`], "personal");
  assert.equal(before["addon.monitor.mode"], "fast");
  assert.equal(before["addon.monitor.interval"], "15");
  assert.equal(before["addon.monitor.enabled"], "on");
  assert.equal(before["addon.monitor.note"], "idle");

  await send(view, EXTENDED_CHANGE);
  const changed = await reported(view, "바꾼 설정", 6);
  assert.equal(changed["org.personal.name"], "Home");
  assert.equal(changed["org.personal.color"], "#123456");
  assert.equal(changed["addon.monitor.mode"], "deep");
  assert.equal(changed["addon.monitor.interval"], "30");
  assert.equal(changed["addon.monitor.enabled"], "off");
  assert.equal(changed["addon.monitor.note"], "watching");

  const openTab = async (v, name) => {
    const tab = await v.find(
      () => [...v.doc.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim() === name),
      `${name} tab`,
    );
    tab.dispatchEvent(new v.doc.defaultView.MouseEvent("mousedown", { bubbles: true, button: 0 }));
  };
  const checkOrgRow = async (v) => {
    await openTab(v, "조직");
    const homeEdit = await v.find(
      () => v.doc.querySelector('button[aria-label="Home 편집"]'),
      "Home org row",
    );
    const orgRow = homeEdit.closest(".settings-row");
    assert.ok(orgRow.textContent.includes("Home"));
    assert.equal(
      orgRow.querySelector('span[aria-hidden="true"]').style.backgroundColor,
      "rgb(18, 52, 86)",
    );
  };
  const setTextInput = (v, label, nextValue) => {
    const input = v.doc.querySelector(`input[aria-label="${label}"]`);
    assert.ok(input, `input ${label} exists`);
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set;
    setter.call(input, nextValue);
    input.dispatchEvent(new v.doc.defaultView.Event("input", { bubbles: true }));
    return input;
  };
  const checkAddonControls = async (v, expected) => {
    await openTab(v, "애드온");
    assert.equal(await trigger(v, "Monitor · Mode"), expected.mode);
    const intervalInput = await v.find(
      () => v.doc.querySelector('input[aria-label="Monitor · Interval"]'),
      "Monitor · Interval input",
    );
    assert.equal(intervalInput.value, String(expected.interval));
    const enabledSwitch = await v.find(
      () => v.doc.querySelector('button[role="switch"][aria-label="Monitor · Enabled"]'),
      "Monitor · Enabled switch",
    );
    assert.equal(enabledSwitch.dataset.state, expected.enabled ? "checked" : "unchecked");
    const noteInput = await v.find(
      () => v.doc.querySelector('input[aria-label="Monitor · Note"]'),
      "Monitor · Note input",
    );
    assert.equal(noteInput.value, expected.note);
  };

  await settingsScreen(view);
  await checkOrgRow(view);
  await checkAddonControls(view, { mode: "deep", interval: 30, enabled: false, note: "watching" });

  setTextInput(view, "Monitor · Interval", "2");
  await view.find(
    () =>
      view.doc
        .querySelector('section[aria-label="애드온 설정"] [role="alert"]')
        ?.textContent.includes("5에서 60"),
    "interval min validation alert",
  );
  const unchangedBeforeValid = await app.backend.invoke("read_profile_section", {
    section: "addon-settings",
  });
  assert.equal(unchangedBeforeValid.monitor.interval, 30);

  setTextInput(view, "Monitor · Interval", "45");
  await view.find(
    () => !view.doc.querySelector('section[aria-label="애드온 설정"] [role="alert"]'),
    "interval validation alert cleared",
  );
  const modeTrigger = await view.find(
    () => view.doc.querySelector('button[aria-label="Monitor · Mode"]'),
    "Monitor · Mode select",
  );
  modeTrigger.dispatchEvent(
    new view.doc.defaultView.KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Enter",
    }),
  );
  const fastOption = await view.find(
    () =>
      [...view.doc.querySelectorAll('[role="option"]')].find(
        (el) => el.textContent.trim() === "fast",
      ),
    "fast option",
  );
  fastOption.click();
  await view.find(
    () =>
      view.doc.querySelector('button[aria-label="Monitor · Mode"]')?.textContent.trim() === "fast",
    "Monitor · Mode changed to fast",
  );
  const enabledSwitch = await vFindSwitch(view);
  function vFindSwitch(v) {
    return v.find(
      () => v.doc.querySelector('button[role="switch"][aria-label="Monitor · Enabled"]'),
      "Monitor · Enabled switch ready",
    );
  }
  enabledSwitch.click();
  await view.find(
    () =>
      view.doc.querySelector('button[role="switch"][aria-label="Monitor · Enabled"]')?.dataset
        .state === "checked",
    "Monitor · Enabled toggled on",
  );
  setTextInput(view, "Monitor · Note", "ready");
  const persistedFromUi = await view.find(async () => {
    const saved = await app.backend.invoke("read_profile_section", {
      section: "addon-settings",
    });
    const isSavedFromUi =
      saved?.monitor?.mode === "fast" &&
      saved?.monitor?.interval === 45 &&
      saved?.monitor?.enabled === true &&
      saved?.monitor?.note === "ready";
    return isSavedFromUi ? saved : null;
  }, "add-on settings saved from the settings screen");
  assert.deepEqual(persistedFromUi, {
    monitor: { mode: "fast", interval: 45, enabled: true, note: "ready" },
  });
  await view.click("오늘");

  await send(view, ASK_UI);
  const syncedToChat = await reported(view, "현재 설정", count, ASK_UI);
  assert.equal(syncedToChat["addon.monitor.mode"], "fast");
  assert.equal(syncedToChat["addon.monitor.interval"], "45");
  assert.equal(syncedToChat["addon.monitor.enabled"], "on");
  assert.equal(syncedToChat["addon.monitor.note"], "ready");

  const approvalCard = (text) =>
    view.find(
      () =>
        [...view.doc.querySelectorAll(".approval-card")].find((el) =>
          el.textContent.includes(text),
        ),
      `${text} approval card`,
    );

  await send(view, REMOTE_ON);
  const remoteCard = await approvalCard("원격 연결 (remote.enabled): off → on");
  assert.match(remoteCard.textContent, /티투이 설정 변경/);
  await view.click("거절");
  await view.find(() => !view.doc.querySelector(".approval-card"), "remote approval denied");
  assert.equal(
    (await app.backend.invoke("remote_control", { action: { kind: "status" } })).url,
    null,
  );

  await send(view, REMOTE_ON);
  await approvalCard("원격 연결 (remote.enabled): off → on");
  await view.click("이번만 허용");
  await view.find(() => !view.doc.querySelector(".approval-card"), "remote approval confirmed");
  await view.find(
    () => view.doc.body.textContent.includes("off → on · 원격 연결 상태에 바로 반영"),
    "remote enabled applied",
  );
  const liveRemote = await app.backend.invoke("remote_control", { action: { kind: "status" } });
  assert.match(liveRemote.url ?? "", /^http:\/\/127\.0\.0\.1:\d+$/);
  await send(view, ASK_REMOTE_ON);
  const afterRemoteOn = await reported(view, "현재 설정", count, ASK_REMOTE_ON);
  assert.equal(afterRemoteOn["remote.enabled"], "on");

  await send(view, REMOTE_OFF);
  await approvalCard("원격 연결 (remote.enabled): on → off");
  await view.click("이번만 허용");
  await view.find(() => !view.doc.querySelector(".approval-card"), "remote disable confirmed");
  await view.find(
    () => view.doc.body.textContent.includes("on → off · 원격 연결 상태에 바로 반영"),
    "remote disabled applied",
  );
  assert.equal(
    (await app.backend.invoke("remote_control", { action: { kind: "status" } })).url,
    null,
  );

  await send(view, SHARE_ACCOUNT);
  const firstShareCard = await approvalCard(`account.${accountId}.organizations`);
  assert.match(firstShareCard.textContent, /personal → company/);
  await view.click("거절");
  await view.find(() => !view.doc.querySelector(".approval-card"), "share approval denied");

  const checkCompanyVault = async (v, expectedPresent) => {
    v.doc.defaultView.location.hash = "vault";
    const select = await v.find(
      () => v.doc.querySelector('[role="combobox"][aria-label="조직 태그"]'),
      "vault org select",
    );
    select.dispatchEvent(
      new v.doc.defaultView.KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
      }),
    );
    const option = await v.find(
      () =>
        [...v.doc.querySelectorAll('[role="option"]')].find(
          (el) => el.textContent.trim() === "Company",
        ),
      "Company option",
    );
    option.click();
    const secretsTab = await v.find(
      () =>
        [...v.doc.querySelectorAll('[role="tab"]')].find(
          (el) => el.textContent.trim() === "API 키·비밀번호",
        ),
      "API keys tab",
    );
    secretsTab.dispatchEvent(
      new v.doc.defaultView.MouseEvent("mousedown", { bubbles: true, button: 0 }),
    );
    const panel = await v.find(() => {
      const body = v.doc.getElementById(secretsTab.getAttribute("aria-controls"));
      return body?.getAttribute("data-state") === "active" && body.firstElementChild ? body : null;
    }, "API keys panel");
    if (expectedPresent) {
      await v.find(
        () => panel.textContent.includes("Shared GitHub"),
        "shared account in Company vault",
      );
    } else {
      await v.find(() => panel.querySelector(".account-empty"), "empty Company vault");
      assert.ok(!panel.textContent.includes("Shared GitHub"));
    }
  };

  await checkCompanyVault(view, false);
  await view.click("오늘");

  await send(view, SHARE_ACCOUNT);
  await approvalCard(`account.${accountId}.organizations`);
  await view.click("이번만 허용");
  await view.find(() => !view.doc.querySelector(".approval-card"), "share approval confirmed");
  await checkCompanyVault(view, true);

  view = await app.restart();
  await settingsScreen(view);
  await checkOrgRow(view);
  await checkAddonControls(view, { mode: "fast", interval: 45, enabled: true, note: "ready" });

  await checkCompanyVault(view, true);
  await view.click("오늘");

  await send(view, ASK_REOPENED);
  const reopened = await reported(view, "현재 설정", count, ASK_REOPENED);
  assert.equal(reopened["org.personal.name"], "Home");
  assert.equal(reopened["org.personal.color"], "#123456");
  assert.equal(reopened["remote.enabled"], "off");
  assert.equal(reopened[`account.${accountId}.organizations`], "company");
  assert.equal(reopened["addon.monitor.mode"], "fast");
  assert.equal(reopened["addon.monitor.interval"], "45");
  assert.equal(reopened["addon.monitor.enabled"], "on");
  assert.equal(reopened["addon.monitor.note"], "ready");

  const orgsDoc = await app.backend.invoke("read_profile_section", { section: "organizations" });
  assert.equal(orgsDoc.organizations[0].name, "Home");
  assert.equal(orgsDoc.organizations[0].color, "#123456");
  assert.deepEqual(orgsDoc.accounts[0].scope, ["company"]);
  assert.deepEqual(orgsDoc.defaults, []);
  const addonSettings = await app.backend.invoke("read_profile_section", {
    section: "addon-settings",
  });
  assert.deepEqual(addonSettings, {
    monitor: { mode: "fast", interval: 45, enabled: true, note: "ready" },
  });
  assert.deepEqual(
    app.errors.filter(([command]) =>
      /profile_section|app_data|pet_set|workspace_run|workspace_mutate/.test(command),
    ),
    [],
  );
});
