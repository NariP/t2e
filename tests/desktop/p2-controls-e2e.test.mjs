import assert from "node:assert/strict";
import test from "node:test";
import { ui as settingsUi } from "./addon-helpers.mjs";
import {
  act,
  conversationApp,
  dom,
  problems,
  projectWith,
  runs,
  until,
} from "./conversation-helpers.mjs";

const selectNamed = (ui, name, root) =>
  ui
    .all('[role="combobox"]', root)
    .find((el) => el.getAttribute("aria-label") === name && !el.hasAttribute("data-disabled"));

async function pick(ui, name, option, root) {
  const trigger = await until(() => selectNamed(ui, name, root?.()), `${name} select`);
  ui.key(trigger, "Enter");
  const choices = await until(() => {
    const items = ui.all('[role="option"]');
    return items.length ? items : null;
  }, `${name} options`);
  const labels = choices.map((el) => el.textContent.trim());
  choices[labels.indexOf(option)].click();
  await until(() => selectNamed(ui, name, root?.())?.textContent.includes(option), option);
  return labels;
}

test("/insights opens the local diagnostics beside the conversation and sends nothing to the runner", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const { id: thread } = await act(app, {
    kind: "newThread",
    space: project,
    title: "Parser work",
  });
  await act(app, { kind: "localExchange", id: thread, text: "Note", answer: "Noted" });
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.openSession("Parser work");
  ui.type(await ui.composer(), "/insights");
  const option = await until(
    () =>
      ui
        .all('[role="option"]')
        .find((el) => el.querySelector("strong")?.textContent === "/insights"),
    "/insights option",
  );
  assert.match(option.textContent, /인사이트/);
  option.click();
  const panel = await until(
    () => view.doc.querySelector("#workbench-panel .insights-panel"),
    "insights panel",
  );
  assert.equal(
    view.doc.querySelector('#workbench-panel [role="tab"][aria-selected="true"]').textContent,
    "인사이트",
  );
  assert.equal(panel.querySelector("h2").textContent, "로컬 인사이트");
  assert.match(panel.textContent, /외부 전송 없이/);
  assert.match(panel.textContent, /로컬 전용 집계/);
  const metrics = () =>
    Object.fromEntries(
      [...panel.querySelectorAll(".insights-kpi")].map((el) => [
        el.querySelector("span").textContent,
        el.querySelector("strong").textContent,
      ]),
    );
  await until(() => metrics()["분석 세션"] === "1개", "the saved conversation counted");
  assert.deepEqual(Object.keys(metrics()), [
    "분석 세션",
    "현재 컨텍스트 합계",
    "평균 캐시 히트율",
    "대기 중인 후속 요청",
  ]);
  assert.ok(panel.querySelector('[aria-label="토큰 핫스팟 세션"]'));
  assert.equal((await ui.composer()).value, "");
  assert.equal((await runs(app)).length, 0);
  assert.deepEqual(problems(app), []);
});

async function providerSettings(view) {
  const ui = dom(view);
  const { openSettingsTab } = settingsUi(view);
  const open = () => openSettingsTab("AI · 프로필");
  await open();
  const registry = () => view.doc.querySelector('[aria-label="커스텀 LLM 제공자 레지스트리"]');
  await until(registry, "custom provider registry");
  return { ui, registry, open, openSettingsTab };
}

test("settings keep custom providers with their capability limits, and refuse an incomplete one", async (t) => {
  const app = await conversationApp(t);
  const { ui, registry, open, openSettingsTab } = await providerSettings(app.view);
  const field = (name) =>
    ui
      .all("label", registry())
      .find((el) => el.querySelector("span")?.textContent === name)
      .querySelector("input");
  const submit = () =>
    ui
      .all("button", registry())
      .find((el) => el.textContent.trim() === "커스텀 제공자 추가")
      .click();
  const rows = () =>
    ui.all(".custom-provider-item", registry()).map((el) => ({
      name: el.querySelector("strong").textContent,
      text: el.textContent,
    }));
  await until(
    () => /등록된 커스텀 제공자가 없어요/.test(registry().textContent),
    "empty custom providers",
  );
  assert.match(registry().textContent, /평문 대신 금고\(Vault\) 별칭/);
  submit();
  await until(() => registry().querySelector('[role="alert"]'), "missing name");
  assert.match(registry().querySelector('[role="alert"]').textContent, /이름을 입력/);
  assert.deepEqual(rows(), []);

  const add = async (protocol, name, model, baseUrl, vaultAlias = "") => {
    const offered = await pick(ui, "커스텀 제공자 프로토콜", protocol, registry);
    assert.deepEqual(offered, ["OpenAI-Compatible", "Anthropic API", "Ollama", "LM Studio"]);
    ui.type(field("표시 이름"), name);
    if (baseUrl) ui.type(field("Base URL"), baseUrl);
    ui.type(field("모델 ID"), model);
    if (vaultAlias) ui.type(field("Vault 키 별칭 (로컬은 선택)"), vaultAlias);
    await until(() => field("모델 ID").value === model, "model typed");
    submit();
    await until(() => rows().some((row) => row.name === name), `${name} listed`);
  };
  await add("Ollama", "Sample Local", "sample-small");
  await add(
    "Anthropic API",
    "Sample Cloud",
    "sample-large",
    "https://api.example.invalid/v1",
    "anthropic.sample.key",
  );
  const check = () => {
    const local = rows().find((row) => row.name === "Sample Local");
    const cloud = rows().find((row) => row.name === "Sample Cloud");
    assert.ok(local, "Sample Local row");
    assert.ok(cloud, "Sample Cloud row");
    assert.match(local.text, /Ollama.*sample-small/);
    assert.match(local.text, /Code Mode 미지원 · 채팅\/도구 제한 모드/);
    assert.match(cloud.text, /Tools.*Vision.*Code Mode/);
    assert.doesNotMatch(cloud.text, /미지원/);
  };
  assert.ok(!registry().querySelector('[role="alert"]'));
  check();
  await openSettingsTab("일반");
  await until(() => !registry(), "another settings tab");
  await open();
  await until(registry, "registry reopened");
  await until(() => rows().length === 2, "reopened custom providers");
  check();
  (await ui.button("Sample Local 삭제")).click();
  await until(() => rows().length === 1, "provider removed");
  assert.equal(rows()[0].name, "Sample Cloud");
  assert.deepEqual(problems(app), []);
});

test("settings switch the active profile and say that running work is not interrupted", async (t) => {
  const app = await conversationApp(t);
  const { ui } = await providerSettings(app.view);
  const switchProvider = async (name) => {
    const tab = await until(
      () =>
        ui
          .all('[aria-label="AI 실행기 선택"] [role="tab"]')
          .find((el) => el.textContent.trim() === name),
      `${name} provider tab`,
    );
    tab.click();
    return until(
      () => ui.all('[role="tabpanel"]').find((el) => el.getAttribute("aria-label") === name),
      `${name} panel`,
    );
  };
  for (const name of ["Claude Code", "Codex", "Gemini"]) {
    const panel = await switchProvider(name);
    await until(() => panel.querySelector(".runner-profile-row"), `${name} profiles`);
    assert.match(
      app.view.doc.querySelector(".settings-panel").textContent,
      /새 실행부터 적용되며 실행 중인 세션은 중단되지 않아요/,
      name,
    );
  }
  const section = () =>
    ui.all('[role="tabpanel"]').find((el) => el.getAttribute("aria-label") === "Claude Code");
  await switchProvider("Claude Code");
  const button = (name, root) => {
    const found = ui.all("button", root).find((el) => el.textContent.trim() === name);
    assert.ok(found, name);
    return found;
  };
  const rows = () =>
    ui.all(".runner-profile-row", section()).map((el) => ({
      el,
      name: el.querySelector("strong").textContent,
      active: el.classList.contains("is-active"),
    }));
  const [first] = rows();
  assert.equal(first.active, true);
  button("+ 프로필 추가", section()).click();
  const label = await until(
    () => section().querySelector('[aria-label="새 프로필 이름"]'),
    "new profile form",
  );
  ui.type(label, "Second profile");
  await until(
    () => !label.form.querySelector('button[type="submit"]').disabled,
    "profile can be added",
  );
  label.form.querySelector('button[type="submit"]').click();
  const second = await until(
    () => rows().find((row) => row.name === "Second profile"),
    "second profile",
  );
  assert.equal(second.active, false);
  const others = async () => {
    const result = [];
    for (const name of ["Codex", "Gemini"]) {
      const panel = await switchProvider(name);
      result.push(panel.querySelector(".is-active strong").textContent);
    }
    await switchProvider("Claude Code");
    return result;
  };
  const before = await others();
  const target = () => rows().find((row) => row.name === "Second profile");
  await until(() => !button("전환", target().el).disabled, "switch ready");
  button("전환", target().el).click();
  await until(() => target()?.active, "switched");
  assert.equal(rows().filter((row) => row.active).length, 1);
  assert.deepEqual(await others(), before);
  const status = await app.backend.invoke("runner_profiles_status", {});
  const claude = status.providers.claude;
  assert.equal(
    claude.profiles.find((profile) => profile.id === claude.activeProfileId).label,
    "Second profile",
  );
  assert.deepEqual(problems(app), []);
});

test("a routine's busy choice offers queue, skip and reject, is saved, and is still chosen when reopened", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  const name = "대화 중일 때 (whenBusy)";
  const labels = {
    queue: "대기열에 넣기 (queue)",
    skip: "이번 실행 건너뛰기 (skip)",
    reject: "실행 거절 알리기 (reject)",
  };
  const dialog = () => view.doc.querySelector(".routine-dialog");
  const saved = () =>
    app.backend.invoke("routines_control", {
      organization: "personal",
      action: { kind: "list" },
    });
  ui.w.location.hash = "routines";
  await ui.click("루틴 추가");
  const trigger = await until(() => selectNamed(ui, name, dialog() ?? undefined), "busy choice");
  assert.match(trigger.textContent, /queue/);
  assert.match(dialog().textContent, /끝난 뒤 순서대로 이어서 실행/);
  ui.type(dialog().querySelector('[aria-label="루틴 이름"]'), "Nightly check");
  ui.type(dialog().querySelector('[aria-label="루틴 지침"]'), "Summarize the synthetic notes");
  await pick(ui, "루틴 실행기", "Codex", dialog);
  assert.deepEqual(await pick(ui, name, labels.skip, dialog), Object.values(labels));
  assert.match(dialog().textContent, /이번 회차를 조용히 건너뛰어요/);
  await pick(ui, name, labels.reject, dialog);
  assert.match(dialog().textContent, /거절하고 실행 기록에 남겨요/);
  dialog().querySelector('button[type="submit"]').click();
  await until(async () => (await saved()).length === 1, "routine saved");
  assert.equal((await saved())[0].spec.whenBusy, "reject");
  await until(() => !dialog(), "editor closed");
  await ui.shows("바쁘면 거절");
  await ui.click("수정");
  const reopened = await until(() => selectNamed(ui, name, dialog() ?? undefined), "saved choice");
  assert.match(reopened.textContent, /reject/);
  assert.deepEqual(problems(app), []);
});
