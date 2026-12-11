import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { installDirect, sampleAddon } from "./addon-helpers.mjs";
import {
  act,
  conversationApp,
  dom,
  organizations,
  problems,
  projectWith,
  until,
} from "./conversation-helpers.mjs";

const writer = (id, owner, label) => ({
  id,
  owner,
  label,
  scope: [owner],
  service: "gemini",
  kind: "api-key",
  secretRef: `secret-${id}`,
});

test("panels open as tabs beside each conversation, each conversation keeps its own tabs and unsent panel drafts, and a panel's account follows the conversation's organization", async (t) => {
  const app = await conversationApp(t, {
    organizations: {
      ...organizations,
      accounts: [
        writer("2f0c7a1e-3b4d-4e5f-8a9b-0c1d2e3f4a51", "personal", "Home writer"),
        writer("2f0c7a1e-3b4d-4e5f-8a9b-0c1d2e3f4a52", "company", "Studio writer"),
      ],
    },
  });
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
    body()?.querySelector('[role="combobox"][aria-label="윤문에 사용할 계정"]')?.textContent;
  const draft = () => body()?.querySelector('textarea[aria-label="윤문 원문"]');
  const polish = async () => {
    const box = await ui.composer();
    ui.type(box, "/polish");
    const option = await until(
      () =>
        ui
          .all('[role="option"]')
          .find((el) => el.querySelector("strong")?.textContent === "/polish"),
      "/polish option",
    );
    option.click();
    await until(() => tabs().includes("윤문") && draft(), "polish tab");
  };

  await ui.openProjects();
  await ui.openSession("Garden plan");
  await ui.shows("Garden plan ready");
  assert.equal(panel().hidden, true);
  await polish();
  assert.equal(panel().hidden, false);
  assert.ok(view.doc.querySelector(".workbench-main").textContent.includes("Garden plan ready"));
  await until(
    () => account()?.includes("Home writer"),
    "personal account in the Personal conversation",
  );
  assert.equal(body().querySelector('[aria-label="계정 태그"]'), null);
  ui.type(draft(), "Herb notes to tidy");

  await ui.openSession("Studio launch");
  await ui.shows("Studio launch ready");
  await until(() => !tabs().includes("윤문"), "the other conversation starts without that tab");
  await polish();
  await until(
    () => account()?.includes("Studio writer"),
    "company account in the Company conversation",
  );
  assert.equal(draft().value, "");
  ui.type(draft(), "Poster copy");

  await ui.openSession("Garden plan");
  await until(() => draft()?.value === "Herb notes to tidy", "first conversation's draft kept");
  assert.deepEqual(tabs(), ["윤문"]);
  await until(() => account()?.includes("Home writer"), "personal account again");
  await ui.openSession("Studio launch");
  await until(() => draft()?.value === "Poster copy", "second conversation's draft kept");
  await until(() => account()?.includes("Studio writer"), "company account again");
});

test("open_panel opens built-in panels like vault-add and installed addon panels in the workbench", async (t) => {
  const app = await conversationApp(t);
  const installed = await installDirect(app, sampleAddon());
  await projectWith(app);
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      "키 등록 열어줘": [{ action: "open_panel", args: { panel: "vault-add" } }],
      "보드 애드온 열어줘": [
        { action: "open_panel", args: { panel: `addon:${installed.id}:board` } },
      ],
    }),
  );
  const view = await app.restart();
  const ui = dom(view);
  const tabs = () =>
    [...(view.doc.getElementById("workbench-panel")?.querySelectorAll('[role="tab"]') ?? [])].map(
      (el) => el.textContent.trim(),
    );

  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("키 등록 열어줘");
  await until(() => tabs().includes("키 등록"), "vault-add tab opened");

  await ui.send("보드 애드온 열어줘");
  await until(() => tabs().includes("Sample board"), "addon panel tab opened");
  assert.deepEqual(problems(app), []);
});

test("open_panel tool events open vault-import, vault-transfer and figma-login panels in the workbench", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const thread = (await act(app, { kind: "newThread", space: project, title: "Open dialogs" })).id;
  await act(app, { kind: "localExchange", id: thread, text: "Start", answer: "Ready" });
  const emitOpenPanel = (panel) => {
    const db = new DatabaseSync(join(app.root, "workspace.sqlite3"), { timeout: 5000 });
    const id = randomUUID();
    const detail = JSON.stringify({
      event: "t2e-tool",
      id,
      action: "open_panel",
      result: { panel, targetOrg: "personal", ui: {} },
    });
    db.prepare(
      "INSERT INTO run_activities(thread,request,text,detail,at) VALUES(?,?,?,?,unixepoch())",
    ).run(thread, id, "open_panel", detail);
    db.close();
  };

  const view = await app.restart();
  const ui = dom(view);
  const panel = () => view.doc.getElementById("workbench-panel");
  const tabs = () =>
    [...(panel()?.querySelectorAll('[role="tab"]') ?? [])].map((el) => el.textContent.trim());

  await ui.openProjects();
  await ui.openSession("Open dialogs");
  await ui.shows("Ready");

  emitOpenPanel("vault-import");
  await until(
    () =>
      tabs().includes("키·비밀번호 가져오기") &&
      panel()?.textContent.includes(".env 가져오기…") &&
      panel()?.textContent.includes("비밀번호 CSV 가져오기…"),
    "vault-import panel opened",
  );

  emitOpenPanel("vault-transfer");
  await until(
    () =>
      tabs().includes("금고 이전") &&
      panel()?.textContent.includes("다른 티투이 프로필에서 계정 이전…"),
    "vault-transfer panel opened",
  );

  emitOpenPanel("figma-login");
  await until(
    () =>
      tabs().includes("Figma 로그인") &&
      panel()?.querySelector(".figma-connection") &&
      panel()?.textContent.includes("연결 상태 확인"),
    "figma-login panel opened",
  );
  assert.deepEqual(problems(app), []);
});
