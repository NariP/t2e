import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openApp } from "./app.mjs";

const ASK = "지금 설정 값 전부 알려줘";
const CHANGE = "설정 이렇게 바꿔줘";
const RUNNERS = ["claude", "codex", "gemini"];
const TIERS = ["lead", "design", "review", "build", "light"];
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
  await view.click("요청 보내기");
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

async function settingsScreen(view) {
  await view.click("연결 및 설정");
  return view.find(() => view.doc.querySelector(".settings-panel"), "settings screen");
}
const trigger = (view, label) =>
  view.find(
    () => view.doc.querySelector(`button[aria-label="${label}"]`)?.textContent.trim(),
    label,
  );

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
  const listed = [...keys, "org.personal.name", "org.personal.color", "remote.enabled"];
  await send(view, ASK);
  const bare = await reported(view, "현재 설정", listed.length - 1);
  assert.ok(!("addon.pet.window" in bare), "a missing add-on has no settings to report");
  const addon = (path) => readFile(join("addons/desktop-pet", path), "utf8").then(JSON.parse);
  await app.backend.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "local:desktop-pet",
      bundle: {
        manifest: await addon("artifact.json"),
        files: { "panels/pet.json": await addon("panels/pet.json") },
      },
      context: null,
    },
  });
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

  await send(view, CHANGE);
  const after = await reported(view, "바꾼 설정", keys.length);
  for (const [key, value] of Object.entries(changes))
    assert.equal(after[key], value, `${key} is reported as changed in the conversation`);
  assert.match(view.doc.body.textContent, /light → dark · 앱 화면에 바로 반영/);
  assert.match(view.doc.body.textContent, /off → on · 바탕화면의 티투이 펫 창에 바로 반영/);
  assert.match(view.doc.body.textContent, /off → 09:00-18:00 · 1분 안에 잠자기 방지에 반영/);
  await view.find(() => view.doc.documentElement.classList.contains("dark"), "dark theme applied");

  const check = async (v) => {
    await settingsScreen(v);
    assert.equal(await trigger(v, "테마"), "다크");
    assert.equal(await trigger(v, "사이드바"), "접기");
    assert.equal(await trigger(v, "봇 움직임"), "끄기");
    assert.equal(await trigger(v, "실행 기록 보관 기간"), "90일");
    await v.find(
      () => v.doc.querySelector('button[aria-label="기본 보기로"]')?.dataset.state === "checked",
      "hide switch on",
    );
    await v.find(
      () =>
        [...v.doc.querySelectorAll(".settings-panel label")]
          .find((l) => l.textContent.includes("막힘 측정 켜기"))
          ?.querySelector("button")?.dataset.state === "checked",
      "debug checkbox on",
    );
    await v.find(
      () =>
        [...v.doc.querySelectorAll(".settings-panel button")].some(
          (b) =>
            b.textContent.trim() === "끄기" &&
            b.closest(".settings-row")?.textContent.includes("티투이"),
        ),
      "pet window shown as on",
    );
    const tab = await v.find(
      () =>
        [...v.doc.querySelectorAll('[role="tab"]')].find(
          (b) => b.textContent.trim() === "AI 기본값",
        ),
      "AI defaults tab",
    );
    tab.dispatchEvent(new v.doc.defaultView.MouseEvent("mousedown", { bubbles: true, button: 0 }));
    assert.equal(await trigger(v, "첫 리뷰 기본 실행기"), "Codex");
    assert.equal(await trigger(v, "교차 검증 기본 실행기"), "Claude Code");
    const shown = [
      ...RUNNERS.map((r) => `${r}-fixture-model`),
      ...TIERS.flatMap((t) => RUNNERS.map((r) => `${t}-${r}-model`)),
    ];
    await v.find(
      () =>
        shown.every((model) => v.doc.querySelector(".settings-panel").textContent.includes(model)),
      "every model default and tier on the AI defaults tab",
    );
    await v.click("오늘");
  };
  await check(view);

  view = await app.restart();
  await view.find(() => view.doc.documentElement.classList.contains("dark"), "dark after reopen");
  await check(view);
  await send(view, ASK);
  const reopened = await reported(view, "현재 설정", listed.length, "바꾼 설정");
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
