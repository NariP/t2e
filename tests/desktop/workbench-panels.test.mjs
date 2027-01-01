import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { installDirect, sampleAddon } from "./addon-helpers.mjs";
import {
  act,
  conversationApp,
  dom,
  problems,
  projectWith,
  until,
} from "./conversation-helpers.mjs";

test("panels open as tabs beside each conversation, each conversation keeps its own tabs and unsent panel drafts, and a panel's account follows the conversation's organization", async (t) => {
  const app = await conversationApp(t);
  for (const [name, org, title] of [
    ["garden", "personal", "Garden plan"],
    ["studio", "company", "Studio launch"],
  ]) {
    const { id } = await projectWith(app, name, org);
    const thread = await act(app, { kind: "newThread", space: id, title });
    await act(app, {
      kind: "localExchange",
      id: thread.id,
      text: "Hello",
      answer: `${title} ready`,
    });
  }
  const view = await app.restart();
  const ui = dom(view);
  const panel = () => view.doc.getElementById("workbench-panel");
  const tabs = () => ui.all('[role="tab"]', panel()).map((el) => el.textContent.trim());
  const body = () => ui.all('[role="tabpanel"]', panel()).find((el) => !el.hidden);
  const account = () =>
    ui
      .all('[role="tabpanel"]', panel())
      .map((el) => el.querySelector(".vault-org-badge")?.textContent.trim())
      .find(Boolean);
  const draft = () => body()?.querySelector('textarea[aria-label="리뷰 요청"]');
  const open = async (command, tab, ready) => {
    const box = await ui.composer();
    ui.type(box, `/${command}`);
    const option = await until(
      () =>
        ui
          .all('[role="option"]')
          .find((el) => el.querySelector("strong")?.textContent === `/${command}`),
      `/${command} option`,
    );
    option.click();
    await until(() => tabs().includes(tab) && ready(), `${tab} tab`);
  };
  const key = () => open("key", "키 등록", account);
  const review = () => open("review", "상호 리뷰", draft);

  await ui.openProjects();
  await ui.openSession("Garden plan");
  await ui.shows("Garden plan ready");
  assert.equal(panel().hidden, true);
  await key();
  assert.equal(panel().hidden, false);
  assert.ok(view.doc.querySelector(".workbench-main").textContent.includes("Garden plan ready"));
  await until(() => account() === "Personal", "Personal account in the Personal conversation");
  assert.ok(!body().querySelector('[aria-label="계정 태그"]'));
  await review();
  const blank = draft().value;
  assert.ok(blank);
  ui.type(draft(), "Herb notes to tidy");

  await ui.openSession("Studio launch");
  await ui.shows("Studio launch ready");
  await until(
    () => !tabs().includes("상호 리뷰"),
    "the other conversation starts without that tab",
  );
  await key();
  await until(() => account() === "Company", "company account in the Company conversation");
  await review();
  assert.equal(draft().value, blank);
  ui.type(draft(), "Poster copy");

  await ui.openSession("Garden plan");
  await until(() => draft()?.value === "Herb notes to tidy", "first conversation's draft kept");
  assert.deepEqual(tabs(), ["키 등록", "상호 리뷰"]);
  const showKey = () =>
    ui
      .all('[role="tab"]', panel())
      .find((el) => el.textContent.trim() === "키 등록")
      .click();
  showKey();
  await until(() => account() === "Personal", "personal account again");
  await ui.openSession("Studio launch");
  await until(() => draft()?.value === "Poster copy", "second conversation's draft kept");
  showKey();
  await until(() => account() === "Company", "company account again");
});

test("open_panel opens the built-in key, import, transfer and Figma panels and an installed add-on panel as workbench tabs", async (t) => {
  const app = await conversationApp(t);
  const installed = await installDirect(app, sampleAddon());
  await projectWith(app);
  const opened = [
    { ask: "Open key entry", panel: "vault-add", tab: "키 등록" },
    { ask: "Open the board add-on", panel: `addon:${installed.id}:board`, tab: "Sample board" },
    {
      ask: "Open the import panel",
      panel: "vault-import",
      tab: "키·비밀번호 가져오기",
      texts: [".env 가져오기…", "비밀번호 CSV 가져오기…"],
    },
    {
      ask: "Open the vault transfer",
      panel: "vault-transfer",
      tab: "금고 이전",
      texts: ["다른 티투이 프로필에서 계정 이전…"],
    },
    {
      ask: "Open the Figma sign-in",
      panel: "figma-login",
      tab: "Figma 로그인",
      texts: ["연결 상태 확인"],
      selector: ".figma-connection",
    },
  ];
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify(
      Object.fromEntries(
        opened.map(({ ask, panel }) => [ask, [{ action: "open_panel", args: { panel } }]]),
      ),
    ),
  );
  const view = await app.restart();
  const ui = dom(view);
  const workbench = () => view.doc.getElementById("workbench-panel");
  const tabs = () =>
    [...(workbench()?.querySelectorAll('[role="tab"]') ?? [])].map((el) => el.textContent.trim());

  await ui.openProjects();
  await ui.click("sample-app");
  for (const { ask, panel, tab, texts = [], selector } of opened) {
    await ui.send(ask);
    await until(
      () =>
        tabs().includes(tab) &&
        texts.every((text) => workbench().textContent.includes(text)) &&
        (!selector || workbench().querySelector(selector)),
      `${panel} panel opened`,
    );
  }
  assert.deepEqual(problems(app), []);
});
