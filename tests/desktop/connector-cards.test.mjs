import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { helpers, screen } from "./bot-helpers.mjs";
import {
  answersHandled,
  ask,
  conversationApp,
  dom,
  organizations,
  problems,
  projectWith,
  until,
} from "./conversation-helpers.mjs";
import { cleanup } from "./fixture-host.mjs";

async function standIn(t) {
  const seen = { connections: 0 };
  const server = createServer((socket) => {
    seen.connections++;
    socket.destroy();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup(t, () => new Promise((resolve) => server.close(resolve)));
  return { seen, url: `https://127.0.0.1:${server.address().port}` };
}
const plan = (app, tools) =>
  writeFile(join(app.root, "fixture-runner-tools.json"), JSON.stringify(tools));
async function sends(app) {
  const folder = join(app.root, "connector-runs");
  const names = await readdir(folder).catch(() => []);
  return Promise.all(names.map((name) => readFile(join(folder, name), "utf8")));
}
const connectors = async (app, context) =>
  (await app.backend.invoke("artifact_library", { request: { op: "list", context } })).filter(
    (item) => item.bundle.manifest.kind === "connector",
  );
const cards = (view) => [...view.doc.querySelectorAll('[aria-label="커넥터 미리보기"]')];
const card = (view, index, has = '[aria-label="동작"]') =>
  until(
    () => {
      const found = cards(view)[index];
      return found?.querySelector(has) ? found : null;
    },
    `connector card ${index + 1}`,
  );
const button = (root, name) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === name);
const actions = (root) =>
  [...root.querySelectorAll('[aria-label="동작"] li')].map((li) =>
    [...li.children].map((el) => el.textContent.trim()),
  );
const decisions = (app, decision) =>
  app.backend.calls.filter(
    (c) => c.command === "connector_draft_decide" && c.args.decision === decision,
  );
const approval = (view, text, root = view.doc) =>
  until(
    () => [...root.querySelectorAll(".approval-card")].find((el) => el.textContent.includes(text)),
    `${text} approval`,
  );
async function openProject(app) {
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  return { view, ui };
}

test("AC-28 asking to connect an API opens a preview card without approval, closing it registers and calls nothing, Register saves one connector in the reviewed scope and a new conversation reads through it", async (t) => {
  const api = await standIn(t);
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const scope = { organization: "personal", project };
  const manifest = {
    schemaVersion: 1,
    packageId: "shop",
    name: "Synthetic shop",
    version: "1.0.0",
    kind: "connector",
    baseUrl: api.url,
    actions: [{ id: "list", title: "상품 목록", operation: "read", path: "/products" }],
  };
  await plan(app, { "이 API 연결해줘": [{ action: "connector_draft", args: { manifest } }] });
  const { view, ui } = await openProject(app);

  await ui.send("이 API 연결해줘");
  const first = await card(view, 0);
  assert.match(first.textContent, /Synthetic shop/);
  assert.deepEqual(actions(first), [["상품 목록", "조회"]]);
  assert.match(first.textContent, /등록 전/);
  const [thread] = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  assert.deepEqual(
    await ask(app, { kind: "pendingDecisions", thread: thread.id }),
    [],
    "the preview opens without an approval",
  );
  assert.ok(!view.doc.querySelector(".approval-card"));
  button(first, "닫기").click();
  await until(() => first.textContent.includes("닫았어요"), "closed card");
  assert.ok(!button(first, "등록"));
  assert.deepEqual(await connectors(app, scope), [], "closing registers nothing");
  assert.deepEqual(await sends(app), [], "closing sends nothing");

  await ui.send("이 API 연결해줘");
  const second = await card(view, 1);
  const register = button(second, "등록");
  register.click();
  register.click();
  await until(() => second.textContent.includes("등록했어요"), "registered card");
  assert.equal(decisions(app, "register").length, 1, "a double click registers once");
  assert.deepEqual(decisions(app, "register")[0].args.context, {
    org: "personal",
    projectId: project,
  });
  const saved = await connectors(app, scope);
  assert.equal(saved.length, 1, "exactly one connector is saved");
  assert.deepEqual(saved[0].bundle.manifest, manifest, "the saved connector is the reviewed one");
  assert.equal(saved[0].owner, "personal");
  assert.equal(saved[0].origin, null);
  assert.deepEqual(await connectors(app, { organization: "company" }), []);
  assert.deepEqual(await sends(app), [], "registering sends nothing");

  await plan(app, {
    "상품 목록 보여 줘": [
      { action: "connector", args: {} },
      { action: "connector", args: { connectorId: saved[0].id, action: "list" } },
    ],
  });
  await ui.click("새 대화");
  await ui.send("상품 목록 보여 줘");
  const [read] = await until(async () => {
    const all = await sends(app);
    return all.length ? all : null;
  }, "one read through the connector");
  assert.match(read, new RegExp(`^started ${saved[0].id}\\n`));
  const threads = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  assert.equal(threads.length, 2, "the read ran in a new conversation");
  assert.equal((await sends(app)).length, 1, "the list request made one call");
  assert.equal((await connectors(app, scope)).length, 1);

  const reopened = await openProject(app);
  await reopened.ui.openSession(thread.title);
  const again = [await card(reopened.view, 0), await card(reopened.view, 1)];
  await until(() => again[0].textContent.includes("닫았어요"), "closed state after reopening");
  await until(
    () => again[1].textContent.includes("등록했어요"),
    "registered state after reopening",
  );
  for (const shown of again) assert.ok(!button(shown, "등록"));
  assert.equal(decisions(app, "register").length, 0, "reopening decides nothing");
  assert.equal(api.seen.connections, 0, "nothing reached the stand-in address by another route");
  assert.deepEqual(problems(app), []);
});

test("AC-51 a connector's four actions show their classification, a bot's send is held by its approval and goes once only when allowed, and an ask-mode project conversation sends only after its own approval", async (t) => {
  const api = await standIn(t);
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const h = helpers(app);
  await h.act({ kind: "newBot", org: "personal", name: "Order Helper" });
  const manifest = {
    schemaVersion: 1,
    packageId: "orders",
    name: "Synthetic orders",
    version: "1.0.0",
    kind: "connector",
    baseUrl: api.url,
    actions: [
      { id: "send", title: "주문 알림 보내기", operation: "create", path: "/orders" },
      { id: "list", title: "주문 목록", operation: "read", path: "/orders" },
      { id: "change", title: "주문 고치기", operation: "update", path: "/orders/1" },
      { id: "remove", title: "주문 지우기", operation: "delete", path: "/orders/1" },
    ],
  };
  await plan(app, { "이 API 연결해줘": [{ action: "connector_draft", args: { manifest } }] });
  const { view, ui } = await openProject(app);
  await ui.send("이 API 연결해줘");
  const draft = await card(view, 0);
  assert.deepEqual(actions(draft), [
    ["주문 알림 보내기", "생성"],
    ["주문 목록", "조회"],
    ["주문 고치기", "수정"],
    ["주문 지우기", "삭제"],
  ]);
  button(draft, "등록").click();
  await until(() => draft.textContent.includes("등록했어요"), "registered card");
  const [saved] = await connectors(app, { organization: "personal", project });
  const input = { text: "Synthetic order notice" };
  await plan(app, {
    "주문 알림 보내 줘": [
      { action: "connector", args: { connectorId: saved.id, action: "send", input } },
    ],
  });

  const s = screen(app);
  const pane = () => view.doc.querySelector(".bot-chat-pane");
  const box = await s.openBot("Order Helper");
  await s.say(box, "주문 알림 보내 줘");
  const held = await approval(view, "Synthetic orders · 주문 알림 보내기", pane());
  assert.equal(held.querySelector("strong").textContent, "Synthetic orders · 주문 알림 보내기");
  assert.equal(held.querySelector(".status-badge").textContent, "생성");
  assert.match(held.querySelector("pre").textContent, /Synthetic order notice/);
  assert.deepEqual(await sends(app), [], "nothing is sent before the approval");
  button(held, "거절").click();
  await until(() => !pane().querySelector(".approval-card"), "denied approval closes");
  assert.equal(await answersHandled(app, 1), 1, "the denial is answered once");
  assert.deepEqual(await sends(app), [], "a denied send sends nothing");

  await s.say(await s.openBot("Order Helper"), "주문 알림 보내 줘");
  const allowed = await approval(view, "Synthetic orders · 주문 알림 보내기", pane());
  button(allowed, "이번만 허용").click();
  await until(async () => (await sends(app)).length === 1, "one send after the approval");
  await until(() => !pane().querySelector(".approval-card"), "allowed approval closes");
  assert.equal(await answersHandled(app, 2), 2, "the approval is answered once");
  assert.equal((await sends(app)).length, 1, "the approved send goes once");

  await ui.openProjects();
  await ui.click("sample-app");
  await ui.permission("승인 요청");
  await ui.send("주문 알림 보내 줘");
  const mine = await approval(view, "Synthetic orders · 주문 알림 보내기");
  assert.equal(mine.querySelector(".status-badge").textContent, "생성");
  const [thread] = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  const pending = await ask(app, { kind: "pendingDecisions", thread: thread.id });
  assert.deepEqual(
    pending.map((d) => [d.kind, d.prompt.split("\n")[0]]),
    [["approval", "Synthetic orders · 주문 알림 보내기"]],
    "the approval belongs to this project conversation",
  );
  assert.equal((await sends(app)).length, 1, "the project send waits for its approval");
  button(mine, "이번만 허용").click();
  await until(async () => (await sends(app)).length === 2, "the project send after allowing");
  assert.equal(await answersHandled(app, 3), 3, "the project approval is answered once");
  assert.equal((await sends(app)).length, 2);
  for (const sent of await sends(app)) assert.match(sent, new RegExp(`^started ${saved.id}\\n`));
  assert.equal(api.seen.connections, 0, "nothing reached the stand-in address by another route");
  assert.deepEqual(problems(app), []);
});

test("F08-07 a template draft shows the template's actions, region and account hint, opens key entry when no account exists and registers with the chosen account bound in one step", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  await plan(app, {
    "Mixpanel 연결해 줘": [
      { action: "connector_draft", args: { template: "mixpanel", region: "eu" } },
    ],
  });
  const template = JSON.parse(await readFile("connectors/templates/mixpanel.json", "utf8"));
  const { view, ui } = await openProject(app);
  await ui.send("Mixpanel 연결해 줘");
  const draft = await card(view, 0);
  assert.match(draft.textContent, new RegExp(template.name));
  assert.match(draft.textContent, /지역 eu/);
  assert.deepEqual(
    actions(draft),
    template.actions.map((a) => [a.title, "조회"]),
  );
  assert.ok(draft.textContent.includes(template.authHint), "the template's account hint shows");
  assert.equal(button(draft, "등록").disabled, true, "an account is required");
  button(draft, "키 등록 열기").click();
  await until(() => view.doc.querySelector(".secret-entry"), "key entry panel");

  const account = "5b0f8a52-6a50-4f0e-9c1d-2f6f1f3f7a10";
  const directory = await app.backend.invoke("read_profile_section", { section: "organizations" });
  await app.backend.invoke("write_profile_section", {
    section: "organizations",
    value: {
      ...directory,
      accounts: [
        {
          id: account,
          owner: "personal",
          label: "Synthetic analytics key",
          service: "analytics",
          kind: "api-key",
          scope: ["personal"],
        },
      ],
    },
  });
  view.doc.defaultView.dispatchEvent(new view.doc.defaultView.CustomEvent("t2e-vault-change"));
  await ui.choose("쓸 계정", "Synthetic analytics key · analytics");
  await until(() => !button(draft, "등록").disabled, "register enabled");
  button(draft, "등록").click();
  await until(() => draft.textContent.includes("등록했어요"), "registered card");
  const [saved] = await connectors(app, { organization: "personal", project });
  assert.equal(saved.bundle.manifest.baseUrl, `https://${template.regions.eu}`);
  const after = await app.backend.invoke("read_profile_section", { section: "organizations" });
  assert.deepEqual(after.connectorBindings, [
    {
      connectorId: saved.id,
      org: "personal",
      origin: `https://${template.regions.eu}`,
      service: "analytics",
      keyId: account,
    },
  ]);
  assert.deepEqual(after.accounts, [
    {
      id: account,
      owner: "personal",
      label: "Synthetic analytics key",
      service: "analytics",
      kind: "api-key",
      scope: ["personal"],
    },
  ]);
  assert.deepEqual(
    app.backend.calls.filter((c) => c.command === "write_profile_section").length,
    1,
    "the screen does not write the organizations section back",
  );
  assert.deepEqual(await sends(app), []);

  assert.deepEqual(problems(app), []);
});

test("a generation engine's card says where it sends, what it sends and whether it asks first, and saves one engine for the organization without calling the server", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const { workflow } = JSON.parse(
    await readFile("src-tauri/declarations/generation-examples.json", "utf8"),
  );
  await plan(app, {
    "내 생성 서버 연결해 줘": [{ action: "connector_draft", args: { manifest: workflow } }],
  });
  const { view, ui } = await openProject(app);
  await ui.send("내 생성 서버 연결해 줘");
  const draft = await card(view, 0);
  assert.match(draft.textContent, /주소 http:\/\/127\.0\.0\.1:8188/);
  assert.match(draft.textContent, /보내는 것: 설명, 저장한 워크플로/);
  assert.match(draft.textContent, /확인 없이 바로 만들어요/);
  button(draft, "등록").click();
  await until(() => draft.textContent.includes("등록했어요"), "registered engine");
  const [engine] = await app.backend.invoke("creative_action", {
    request: { op: "engines", organization: "personal" },
  });
  assert.equal(engine.name, workflow.name);
  assert.equal(engine.paid, false);
  assert.deepEqual(await sends(app), []);
  assert.deepEqual(problems(app), []);
});

test("an unknown connector draft id says it cannot be found and a block with extra fields stays plain code", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  await writeFile(
    join(app.root, "fixture-replies.json"),
    JSON.stringify({
      "없는 초안 보여 줘": '```t2e-connector-draft\n{"id":"missing-draft"}\n```',
      "이상한 초안 보여 줘": '```t2e-connector-draft\n{"id":"missing-draft","name":"x"}\n```',
    }),
  );
  const { view, ui } = await openProject(app);
  await ui.send("없는 초안 보여 줘");
  const missing = await card(view, 0, '[role="alert"]');
  assert.equal(
    missing.querySelector('[role="alert"]').textContent,
    "커넥터 미리보기를 불러오지 못했어요. 커넥터 초안을 찾을 수 없어요. 커넥터를 다시 요청해 주세요.",
  );
  assert.ok(!button(missing, "등록"));
  await ui.send("이상한 초안 보여 줘");
  await until(
    () => [...view.doc.querySelectorAll("pre")].find((el) => el.textContent.includes('"name":"x"')),
    "plain code block",
  );
  assert.equal(cards(view).length, 1);
});

test("AC-43 the connector list shows where each connector came from: made here, Git with its address or a folder with its path", async (t) => {
  const app = await conversationApp(t);
  const bundle = (packageId, name) => ({
    manifest: {
      schemaVersion: 1,
      packageId,
      name,
      version: "1.0.0",
      kind: "connector",
      baseUrl: "https://api.example.invalid",
      actions: [{ id: "list", title: "List", operation: "read", path: "/items" }],
    },
    files: {},
  });
  const context = { organization: "personal" };
  await app.backend.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: crypto.randomUUID(),
      context,
      bundle: bundle("made", "Made here"),
    },
  });
  await app.backend.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "git:https://git.example.invalid/tools.git",
      context,
      bundle: bundle("fetched", "From a repository"),
    },
  });
  await app.backend.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "local:/synthetic/tools",
      context,
      bundle: bundle("copied", "From a folder"),
    },
  });
  const view = await app.restart();
  const ui = dom(view);
  ui.key(await ui.button("더 보기"), "Enter");
  (
    await until(
      () => ui.all('[role="menuitem"]').find((el) => el.textContent.trim() === "커넥터"),
      "connectors menu item",
    )
  ).click();
  const rows = () =>
    Object.fromEntries(
      ui
        .all(".connector-rows article")
        .map((row) => [
          row.querySelector("strong").textContent.trim(),
          row.querySelector("small").textContent.trim(),
        ]),
    );
  await until(() => rows()["From a folder"], "installed connectors listed");
  const listed = rows();
  assert.equal(listed["Made here"], "직접 만듦");
  assert.equal(listed["From a repository"], "Git · https://git.example.invalid/tools.git");
  assert.equal(listed["From a folder"], "폴더 · /synthetic/tools");
  assert.deepEqual(problems(app), []);
});

test("AC-54 Today chat asks which organization to use before running a connector without org and auto-selects its bound account", async (t) => {
  const api = await standIn(t);
  const accountId = "8a9b0c1d-2222-4333-8444-555566667777";
  const app = await conversationApp(t, {
    organizations: {
      ...organizations,
      accounts: [
        {
          id: accountId,
          owner: "personal",
          label: "Personal Desk Key",
          service: "desk",
          kind: "api-key",
          secretRef: accountId,
          scope: ["personal"],
        },
      ],
    },
  });
  await app.backend.invoke("store_key", { id: accountId, value: "synthetic-desk-key" });
  const created = await app.backend.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: crypto.randomUUID(),
      context: { organization: "personal" },
      bundle: {
        manifest: {
          schemaVersion: 1,
          packageId: "desk",
          name: "Synthetic Desk",
          version: "1.0.0",
          kind: "connector",
          baseUrl: api.url,
          auth: { type: "api-key", header: "X-Api-Key" },
          actions: [{ id: "list", title: "티켓 목록", operation: "read", path: "/tickets" }],
        },
        files: {},
      },
    },
  });
  const directory = await app.backend.invoke("read_profile_section", { section: "organizations" });
  await app.backend.invoke("write_profile_section", {
    section: "organizations",
    value: {
      ...directory,
      connectorBindings: [
        {
          connectorId: created.id,
          organization: "personal",
          origin: api.url,
          service: "desk",
          keyId: accountId,
        },
      ],
    },
  });
  await plan(app, {
    "티켓 목록 보여 줘": [
      { action: "connector", args: { connectorId: created.id, action: "list" } },
    ],
  });

  const view = await app.restart();
  const ui = dom(view);
  const box = await until(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]:not(:disabled)'),
    "Today composer",
  );
  ui.type(box, "티켓 목록 보여 줘");
  await ui.click("요청 보내기");

  const question = await approval(view, "어느 조직의 커넥터를 쓸까요?");
  assert.ok(button(question, "Personal"), "Personal choice rendered");
  assert.ok(button(question, "Company"), "Company choice rendered");
  assert.deepEqual(await sends(app), [], "nothing runs before organization choice");

  button(question, "Personal").click();
  await ui.click("답변 보내기");
  const [sent] = await until(async () => {
    const all = await sends(app);
    return all.length ? all : null;
  }, "connector call after org choice");
  assert.match(sent, new RegExp(`^started ${created.id}\\n`), "connector ran after org choice");
  await until(() => !view.doc.querySelector(".approval-card"), "question card closes");
  assert.equal(api.seen.connections, 0);
  assert.deepEqual(problems(app), []);
});
