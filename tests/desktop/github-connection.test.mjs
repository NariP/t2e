import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { act, conversationApp, dom, folder, ledger, until } from "./conversation-helpers.mjs";

async function setup(t) {
  const calls = [];
  const app = await conversationApp(
    t,
    {},
    {
      commands: {
        gh_accounts: () => ["active", "chosen"],
        gh_login_start: (args) => {
          calls.push(args);
          return { id: "sign-in" };
        },
        gh_login_cancel: (args) => calls.push(args),
        gh_login_open: (args) => calls.push(args),
      },
    },
  );
  const path = await folder(app, "sample");
  await act(app, { kind: "connectProject", org: "personal", path });
  await dom(app.view).openProjects();
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample");
  const directory = () => app.backend.invoke("read_profile_section", { section: "organizations" });
  const runs = () => ledger(app, "fixture-run-calls.jsonl");
  return { app, view, ui, calls, directory, runs, path };
}

test("a project tool opens the card, waits for approval, resumes with the login and supports scoped changes", async (t) => {
  const { app, ui, calls, directory, runs, path } = await setup(t);
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      "푸시 계정 확인": [{ action: "github_connection", args: { action: "connect" } }],
    }),
  );
  await ui.send("푸시 계정 확인");
  await ui.button("@active 연결");
  assert.equal((await directory()).git, undefined);
  await ui.click("@chosen 연결");
  await until(async () => (await runs()).length === 2, "runner resumed");
  assert.deepEqual(JSON.parse((await runs())[1].text), { connected: true, account: "chosen" });
  await ui.shows("연결됨 · @chosen");
  assert.equal(calls.length, 0);
  await ui.send("깃허브 연결해줘");
  await ui.shows("연결됨 · @chosen");
  await ui.choose("적용 대상", "sample");
  await ui.click("@active 연결");
  await until(async () => (await runs()).length === 3, "repository override");
  const saved = (await directory()).git;
  assert.equal(saved.bindings.length, 2);
  assert.equal(saved.bindings[1].repository, path);
  assert.equal(JSON.parse((await runs())[2].text).account, "active");
  await ui.send("깃허브 연결해줘");
  await ui.shows("연결됨 · @active");
  await ui.click("저장소 지정 해제");
  await ui.button("저장소 지정 해제 승인");
  assert.equal((await directory()).git.bindings.length, 2);
  await ui.click("저장소 지정 해제 승인");
  await until(async () => (await runs()).length === 4, "repository restored");
  assert.equal(JSON.parse((await runs())[3].text).account, "chosen");
  await ui.send("깃허브 연결해줘");
  await ui.click("다른 계정으로 바꾸기");
  await ui.click("@active 연결");
  await until(async () => (await runs()).length === 5, "switch");
  await ui.send("깃허브 연결해줘");
  await ui.click("연결 해제");
  await ui.click("연결 해제 승인");
  await until(async () => (await runs()).length === 6, "disconnect");
  assert.deepEqual(JSON.parse((await runs())[5].text), { connected: false, account: null });
  await ui.shows("GitHub 연결 해제됨");
  assert.equal((await directory()).git.bindings.length, 0);
});

test("the card starts device login only on click, clears codes after cancellation and timeout, and never sends them to the agent", async (t) => {
  const { app, ui, view, calls, runs } = await setup(t);
  await ui.send("깃허브 연결해줘");
  await ui.click("다른 계정으로 로그인");
  assert.equal(calls.length, 0);
  const emit = (event) => view.emit("t2e:gh-login", { id: "sign-in", ...event });
  const code = "MYXX-1234";
  const start = async () => {
    await ui.click("GitHub로 로그인");
    await ui.button("로그인 취소");
    emit({ state: "waiting_browser", code, url: "https://github.com/login/device" });
    await ui.shows(code);
    await ui.button("코드 복사");
  };
  await start();
  assert.equal(calls[0].organizationId, "personal");
  await ui.click("인증 페이지 열기");
  await ui.click("로그인 취소");
  emit({ state: "cancelled" });
  await ui.button("GitHub로 로그인");
  assert.ok(!ui.text().includes(code));
  await start();
  emit({ state: "failed", message: "GitHub 로그인 시간이 만료됐어요." });
  await ui.button("GitHub로 로그인");
  assert.ok(!ui.text().includes(code));
  await start();
  emit({
    state: "succeeded",
    accountId: "saved",
    host: "github.com",
    service: "https://github.com",
    handle: "@octo",
    name: "Octo",
    email: "octo@example.test",
  });
  await until(async () => (await runs()).length === 1, "device login resume");
  assert.deepEqual(JSON.parse((await runs())[0].text), { connected: true, account: "octo" });
  assert.ok(!ui.text().includes(code));
  await ui.shows("연결됨 · @octo");
  const files = (await readdir(app.root)).filter(
    (name) => name.startsWith("workspace.sqlite3") || name.endsWith(".jsonl"),
  );
  assert.ok(files.includes("workspace.sqlite3") && files.includes("fixture-run-calls.jsonl"));
  for (const file of files)
    assert.equal((await readFile(join(app.root, file))).includes(code), false, file);
});

test("global Today requires an explicit organization before it lists local accounts", async (t) => {
  let lists = 0;
  const app = await conversationApp(
    t,
    {},
    {
      commands: {
        gh_accounts: () => {
          lists++;
          return ["chosen"];
        },
      },
    },
  );
  const view = app.view;
  const ui = dom(view);
  const composer = await view.find(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]:not(:disabled)'),
    "Today composer",
  );
  ui.type(composer, "깃허브 연결해줘");
  await view.click("요청 보내기");
  await ui.shows("조직 선택");
  assert.equal(lists, 0);
  await ui.choose("조직 선택", "Company");
  await ui.click("@chosen 연결");
  await ui.shows("연결됨 · @chosen");
  await ui.shows("Local runner response");
  const directory = await app.backend.invoke("read_profile_section", { section: "organizations" });
  assert.equal(directory.git.bindings.length, 1);
  assert.equal(directory.git.bindings[0].org, "company");
});
