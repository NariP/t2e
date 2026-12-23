import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ui as h, ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { conversationApp, dom, projectWith, until } from "./conversation-helpers.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

const orgs = [
  { id: "personal", name: "Personal", color: "#487b69" },
  { id: "company-a", name: "Company A", color: "#5971a7" },
  { id: "company-b", name: "Company B", color: "#ad714c" },
];
const directory = (accounts = []) => ({
  current: "company-a",
  organizations: orgs,
  accounts,
  connectorBindings: [],
  defaults: [],
});
const calls = (app, name) => app.backend.calls.filter((c) => c.command === name);

async function openVault(view, h, tab) {
  view.doc.documentElement.lang = "ko";
  h.key(await view.button("더 보기"), "Enter");
  (await view.find(() => h.byText('[role="menuitem"]', "계정·금고"), "vault menu item")).click();
  const trigger = await view.find(() => h.byText('[role="tab"]', tab), `${tab} tab`);
  h.mouse(trigger);
  return view.find(() => {
    const body = view.doc.getElementById(trigger.getAttribute("aria-controls"));
    return body?.getAttribute("data-state") === "active" && body.firstElementChild ? body : null;
  }, `${tab} panel`);
}

async function choose(view, h, label, option) {
  const trigger = await view.find(
    () => view.doc.querySelector(`[role="combobox"][aria-label="${label}"]:not([data-disabled])`),
    `${label} select`,
  );
  h.key(trigger, "Enter");
  const item = await view.find(() => h.byText('[role="option"]', option), `${option} option`);
  item.click();
  await view.find(() => trigger.textContent.includes(option), `${option} chosen`);
}
const rows = (panel) =>
  [...panel.querySelectorAll(".account-rows article strong")].map((el) => el.textContent.trim());
const profile = (app) => app.backend.invoke("read_profile_section", { section: "organizations" });

async function vaultApp(t, accounts) {
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations: directory(accounts) },
  });
  return { app, view: app.view, h: ui(app.view) };
}

test("F08-02 the encrypted vault starts, locks and unlocks from the vault page through the host vault", async (t) => {
  const { app, view, h } = await vaultApp(t);
  const panel = await openVault(view, h, "API 키·비밀번호");
  await view.find(() => panel.textContent.includes("금고를 시작하면"), "uninitialized vault");
  await view.click("금고 시작");
  await view.find(() => panel.textContent.includes("암호화 저장 0개"), "initialized vault");
  await view.click("잠그기");
  await view.find(() => panel.textContent.includes("잠긴 동안"), "locked vault");
  await view.click("잠금 해제");
  await view.find(() => panel.textContent.includes("암호화 저장"), "unlocked vault");
  assert.deepEqual(
    calls(app, "vault_control")
      .map((c) => c.args.action)
      .filter((a) => a !== "status"),
    ["initialize", "lock", "unlock"],
  );
  const reopened = await app.restart();
  const panel2 = await openVault(reopened, ui(reopened), "API 키·비밀번호");
  await reopened.find(() => panel2.textContent.includes("암호화 저장 0개"), "vault after restart");
});

test("F08-01 a key saved in one organization is stored once in the vault, listed only where its scope allows, archived and restored", async (t) => {
  const shared = {
    id: "0b6c1f2e-1d4a-4f7b-9a43-5f0a3b2c1d10",
    owner: "personal",
    label: "Shared Notion key",
    service: "notion",
    kind: "api-key",
    scope: ["personal", "company-a"],
  };
  const { app, view, h } = await vaultApp(t, [shared]);
  await app.backend.invoke("vault_control", { action: "initialize" });
  const panel = await openVault(view, h, "API 키·비밀번호");
  await view.find(() => rows(panel).includes("Shared Notion key"), "shared key in Company A");
  await view.click("추가");
  const dialog = await view.find(
    () => view.doc.querySelector('[role="dialog"].vault-edit-dialog'),
    "add dialog",
  );
  assert.ok(dialog.textContent.includes("Company A"));
  await view.field("계정 이름", "Company A key");
  await view.field("API 키", "synthetic-company-a-secret");
  await view.click("저장");
  await view.find(() => rows(panel).includes("Company A key"), "new key row");
  const stored = calls(app, "store_key");
  assert.equal(stored.length, 1);
  assert.equal(stored[0].args.value, "synthetic-company-a-secret");
  assert.ok(
    app.backend.calls
      .filter((c) => c.command !== "store_key")
      .every((c) => !JSON.stringify(c.args).includes("synthetic-company-a-secret")),
  );
  assert.ok(!view.doc.body.textContent.includes("synthetic-company-a-secret"));
  const saved = (await profile(app)).accounts.find((a) => a.label === "Company A key");
  assert.deepEqual(
    { owner: saved.owner, scope: saved.scope, kind: saved.kind, ref: saved.secretRef },
    { owner: "company-a", scope: ["company-a"], kind: "api-key", ref: stored[0].args.id },
  );

  await choose(view, h, "조직 태그", "Company B");
  const other = await openVault(view, h, "API 키·비밀번호");
  await view.find(() => other.querySelector(".account-empty"), "Company B list");
  assert.deepEqual(rows(other), []);

  await choose(view, h, "조직 태그", "Company A");
  const again = await openVault(view, h, "API 키·비밀번호");
  await view.find(() => rows(again).includes("Company A key"), "Company A list again");
  await view.click("Company A key 관리");
  const card = await view.find(
    () =>
      [...view.doc.querySelectorAll(".vault-accounts article")].find(
        (a) => a.querySelector("h3")?.textContent === "Company A key",
      ),
    "account card",
  );
  [...card.querySelectorAll("button")].find((b) => b.textContent.includes("보관")).click();
  await view.find(() => !rows(again).includes("Company A key"), "archived away from the list");
  assert.equal((await profile(app)).accounts.find((a) => a.id === saved.id).archived, true);
  h.key(view.doc.activeElement ?? view.doc.body, "Escape");
  await view.find(
    () => !view.doc.querySelector(".account-management-dialog"),
    "account dialog closed",
  );
  const toggle = await view.find(
    () => [...again.querySelectorAll("button")].find((b) => b.textContent === "보관한 항목"),
    "archived toggle",
  );
  toggle.click();
  await view.find(() => rows(again).includes("Company A key"), "archived list");
  await view.click("Company A key 관리");
  const archived = await view.find(
    () =>
      [...view.doc.querySelectorAll(".vault-accounts article")].find(
        (a) => a.querySelector("h3")?.textContent === "Company A key",
      ),
    "archived card",
  );
  [...archived.querySelectorAll("button")].find((b) => b.textContent.includes("복원")).click();
  await view.find(
    () => !archived.isConnected || !archived.textContent.includes("보관됨"),
    "restored",
  );
  assert.equal((await profile(app)).accounts.find((a) => a.id === saved.id).archived, false);
});

async function send(view, text) {
  const box = await view.find(() => view.doc.querySelector("textarea"), "composer");
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value").set;
  setter.call(box, text);
  box.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  await view.click("요청 보내기");
}
const keyPanel = (view) =>
  view.find(() => view.doc.querySelector("#workbench-panel .secret-entry"), "key entry panel");

test("F08-03 /key and asking to add a key open the secure key panel, the value reaches only the vault and never the conversation", async (t) => {
  const { app, view } = await vaultApp(t);
  await app.backend.invoke("vault_control", { action: "initialize" });
  await send(view, "/key");
  let panel = await keyPanel(view);
  assert.ok(panel.textContent.includes("Company A"), panel.textContent.slice(0, 120));
  await view.field("계정 이름", "Chat key");
  const input = await view.field("API 키", "synthetic-chat-secret");
  assert.equal(input.type, "password");
  await view.click("금고에 저장");
  await view.find(() => panel.textContent.includes("금고에 저장했어요."), "saved");
  assert.deepEqual(
    calls(app, "store_key").map((c) => c.args.value),
    ["synthetic-chat-secret"],
  );
  const account = (await profile(app)).accounts.find((a) => a.label === "Chat key");
  assert.deepEqual([account.owner, account.kind], ["company-a", "api-key"]);
  h(view).key(view.doc.activeElement ?? view.doc.body, "Escape");
  await send(view, "키 추가");
  panel = await keyPanel(view);
  assert.ok(view.doc.querySelector("textarea").value === "");
  const leaked = app.backend.calls.filter(
    (c) => c.command !== "store_key" && JSON.stringify(c.args).includes("synthetic-chat-secret"),
  );
  assert.deepEqual(leaked, []);
  assert.deepEqual(
    app.backend.calls.filter((c) => ["workspace_run", "today_dialogue"].includes(c.command)),
    [],
  );
  assert.ok(!view.doc.body.textContent.includes("synthetic-chat-secret"));
});

test("F08-03 in All the key panel offers only real organizations, starts on Personal and saves there", async (t) => {
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations: { ...directory(), current: null } },
  });
  const view = app.view;
  await app.backend.invoke("vault_control", { action: "initialize" });
  await send(view, "/key");
  const panel = await keyPanel(view);
  const tag = await view.find(
    () => panel.querySelector('[role="combobox"][aria-label="키 계정 태그"]'),
    "key organization select",
  );
  assert.equal(tag.textContent.trim(), "Personal");
  h(view).key(tag, "Enter");
  await view.find(() => view.doc.querySelector('[role="option"]'), "organization options");
  assert.deepEqual(
    [...view.doc.querySelectorAll('[role="option"]')].map((o) => o.textContent.trim()),
    ["Personal", "Company A", "Company B"],
  );
  h(view).byText('[role="option"]', "Company B").click();
  await view.field("API 키", "synthetic-all-secret");
  await view.click("금고에 저장");
  await view.find(() => panel.textContent.includes("금고에 저장했어요."), "saved");
  const account = (await profile(app)).accounts.at(-1);
  assert.deepEqual([account.owner, account.scope], ["company-b", ["company-b"]]);
});

async function openImport(view, h, tab) {
  const panel = await openVault(view, h, "API 키·비밀번호");
  await view.click("보관함 관리");
  const trigger = await view.find(() => h.byText('[role="tab"]', tab), `${tab} tab`);
  h.mouse(trigger);
  await view.find(
    () => view.doc.getElementById(trigger.getAttribute("aria-controls"))?.firstElementChild,
    `${tab} body`,
  );
  return panel;
}
const choices = (view, scope = '[role="dialog"]') =>
  [...view.doc.querySelectorAll(`${scope} fieldset label.ui-checkbox`)].map((l) =>
    l.textContent.trim(),
  );
async function tick(view, name, scope = '[role="dialog"]') {
  const label = await view.find(
    () =>
      [...view.doc.querySelectorAll(`${scope} fieldset label.ui-checkbox`)].find(
        (l) => l.textContent.trim() === name,
      ),
    `${name} choice`,
  );
  label.querySelector("button, input").click();
  await view.find(
    () => label.querySelector('[role="checkbox"][data-state="checked"]'),
    `${name} chosen`,
  );
}

test("F08-04 a .env preview shows only key names, and only the chosen key is stored and listed in the current organization", async (t) => {
  const { app, view, h } = await vaultApp(t);
  await app.backend.invoke("vault_control", { action: "initialize" });
  await writeFile(
    join(app.root, "import.env"),
    "SYNTH_ALPHA_KEY=synthetic-alpha-value\nexport SYNTH_BETA_TOKEN='synthetic-beta-value'\n",
  );
  const panel = await openImport(view, h, "키 가져오기");
  await view.click(".env 가져오기…");
  await view.find(() => choices(view).length === 2, "key names");
  assert.deepEqual(choices(view).sort(), ["SYNTH_ALPHA_KEY", "SYNTH_BETA_TOKEN"]);
  assert.ok(!view.doc.body.textContent.includes("synthetic-alpha-value"));
  assert.ok(!view.doc.body.textContent.includes("synthetic-beta-value"));
  await tick(view, "SYNTH_BETA_TOKEN");
  await view.click("선택한 키 가져오기");
  await view.find(() => view.doc.body.textContent.includes("1개를 가져왔어요."), "imported");
  const [chosen] = calls(app, "choose_env_credentials");
  assert.ok(chosen);
  const [applied] = calls(app, "import_env_credentials");
  assert.equal(applied.args.ids.length, 1);
  assert.ok(!JSON.stringify(app.backend.calls).includes("synthetic-beta-value"));
  const account = (await profile(app)).accounts.find((a) => a.label === "SYNTH_BETA_TOKEN");
  assert.deepEqual(
    [account.id, account.owner, account.kind],
    [applied.args.ids[0], "company-a", "api-key"],
  );
  assert.equal((await profile(app)).accounts.length, 1);
  h.key(view.doc.activeElement ?? view.doc.body, "Escape");
  await view.find(() => rows(panel).includes("SYNTH_BETA_TOKEN"), "imported key listed");
});

test("F08-05 a browser password CSV is previewed by site and user, and the chosen login is stored as a password in the current organization", async (t) => {
  const { app, view, h } = await vaultApp(t);
  await app.backend.invoke("vault_control", { action: "initialize" });
  await writeFile(
    join(app.root, "import.csv"),
    "name,url,username,password,note\nWork,https://work.example.invalid/login,ada,synthetic-pass-1,private note\nShop,https://shop.example.invalid/,bo,synthetic-pass-2,\n",
  );
  const panel = await openImport(view, h, "비밀번호 가져오기");
  await view.click("비밀번호 CSV 가져오기…");
  await view.find(() => choices(view).length === 2, "logins");
  assert.deepEqual(choices(view).sort(), [
    "shop.example.invalid · bo",
    "work.example.invalid · ada",
  ]);
  for (const hidden of ["synthetic-pass-1", "private note", "/login"])
    assert.ok(!view.doc.body.textContent.includes(hidden));
  await tick(view, "work.example.invalid · ada");
  await view.click("선택한 계정 가져오기");
  await view.find(() => view.doc.body.textContent.includes("1개를 가져왔어요."), "imported");
  assert.equal(calls(app, "choose_password_csv").length, 1);
  const [applied] = calls(app, "import_env_credentials");
  const account = (await profile(app)).accounts.find((a) => a.id === applied.args.ids[0]);
  assert.deepEqual(
    [account.owner, account.kind, account.service, account.label],
    ["company-a", "password", "work.example.invalid", "work.example.invalid · ada"],
  );
  assert.ok(!JSON.stringify(app.backend.calls).includes("synthetic-pass-1"));
  h.key(view.doc.activeElement ?? view.doc.body, "Escape");
  await view.find(
    () => rows(panel).includes("work.example.invalid · ada"),
    "imported login listed",
  );
});

test("F08-05 a CSV that cannot be read shows a plain failure next to the button and stores nothing", async (t) => {
  const { app, view, h } = await vaultApp(t);
  await writeFile(join(app.root, "import.csv"), "name,url\nWork,https://work.example.invalid/\n");
  await openImport(view, h, "비밀번호 가져오기");
  await view.click("비밀번호 CSV 가져오기…");
  const alert = await view.find(
    () => view.doc.querySelector('[role="dialog"] [role="alert"]'),
    "failure line",
  );
  assert.equal(alert.textContent, "가져오지 못했어요. 파일 형식을 확인한 뒤 다시 골라 주세요.");
  assert.equal((await profile(app)).accounts.length, 0);
  assert.equal(calls(app, "import_env_credentials").length, 0);
});

test("F08-02 vault transfer previews only transferable key and password accounts from another T2E profile and copies only selected entries", async (t) => {
  const source = await makeWorkspaceHost(t);
  await source.invoke("vault_control", { action: "initialize" });
  const apiId = randomUUID();
  const pwId = randomUUID();
  const sessionId = randomUUID();
  await source.invoke("write_profile_section", {
    section: "organizations",
    value: directory([
      {
        id: apiId,
        owner: "personal",
        scope: ["personal"],
        service: "minimax",
        label: "Legacy API key",
        kind: "api-key",
        secretRef: apiId,
      },
      {
        id: pwId,
        owner: "personal",
        scope: ["personal"],
        service: "example.invalid",
        label: "Legacy Login",
        kind: "password",
        secretRef: pwId,
      },
      {
        id: sessionId,
        owner: "personal",
        scope: ["personal"],
        service: "demo",
        label: "Legacy Session",
        kind: "session",
        secretRef: sessionId,
      },
    ]),
  });
  await source.invoke("store_key", { id: apiId, value: "synthetic-transfer-api" });
  await source.invoke("store_key", { id: pwId, value: "synthetic-transfer-pw" });
  await source.invoke("store_key", { id: sessionId, value: "synthetic-transfer-session" });
  await source.close();

  const app = await conversationApp(t, { organizations: directory() });
  await app.backend.invoke("vault_control", { action: "initialize" });
  await cp(source.root, join(app.root, "transfer-source"), { recursive: true });
  await projectWith(app, "vault-proj", "company-a");
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      "금고 이전 열어줘": [{ action: "open_panel", args: { panel: "vault-transfer" } }],
    }),
  );
  const view = await app.restart();

  const c = dom(view);
  await c.openProjects();
  await c.click("vault-proj");
  await c.send("금고 이전 열어줘");
  await view.find(
    () => view.doc.body.textContent.includes("다른 티투이 프로필에서 계정 이전…"),
    "transfer button",
  );
  await view.click("다른 티투이 프로필에서 계정 이전…");
  await view.find(() => choices(view, "#workbench-panel").length === 2, "transferable candidates");
  assert.deepEqual(choices(view, "#workbench-panel").sort(), ["Legacy API key", "Legacy Login"]);
  for (const hidden of [
    "Legacy Session",
    "synthetic-transfer-api",
    "synthetic-transfer-pw",
    "synthetic-transfer-session",
  ]) {
    assert.ok(!view.doc.body.textContent.includes(hidden), `secret/session hidden: ${hidden}`);
  }
  await tick(view, "Legacy Login", "#workbench-panel");
  await view.click("선택한 계정 가져오기");
  await view.find(
    () => view.doc.body.textContent.includes("1개를 가져왔어요."),
    "transfer imported",
  );
  assert.equal(calls(app, "choose_vault_transfer").length, 1);
  const [applied] = calls(app, "apply_vault_transfer");
  assert.equal(applied.args.ids.length, 1);
  assert.ok(!JSON.stringify(app.backend.calls).includes("synthetic-transfer-pw"));
  const saved = (await profile(app)).accounts;
  assert.equal(saved.length, 1);
  assert.deepEqual(
    [saved[0].id, saved[0].owner, saved[0].kind, saved[0].label],
    [applied.args.ids[0], "company-a", "password", "Legacy Login"],
  );
  await until(() => true, "settled");
});
