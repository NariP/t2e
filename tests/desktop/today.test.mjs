import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ui } from "./addon-helpers.mjs";
import { desktopCode, openApp } from "./app.mjs";
import { mountDesktop } from "./dom-fixture.mjs";
import { cleanup, makeWorkspaceHost } from "./fixture-host.mjs";

const organizations = {
  organizations: [
    { id: "personal", name: "Personal", color: "#487b69" },
    { id: "work", name: "Work", color: "#3d6fb6" },
  ],
  current: "personal",
  accounts: [],
  defaults: [],
};

async function project(app, name, org) {
  const path = join(app.root, name);
  await mkdir(path);
  return (
    await app.backend.invoke("workspace_mutate", {
      request: { kind: "connectProject", path, org },
    })
  ).id;
}

async function send(view, text) {
  const h = ui(view);
  const composer = await view.find(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]:not(:disabled)'),
    "Today composer",
  );
  h.type(composer, text);
  await view.click("요청 보내기");
}

async function settle(view, read, name) {
  for (let i = 0; ; i++)
    try {
      return await view.find(read, name);
    } catch (error) {
      if (i === 10) throw error;
    }
}

const STARTED = Date.UTC(2026, 0, 5) / 1000;
const LEASED_UNTIL = Date.UTC(2100, 0, 1) / 1000;
function seedRun(app, thread, finished = false) {
  const db = new DatabaseSync(join(app.root, "workspace.sqlite3"), { timeout: 5000 });
  try {
    if (finished) {
      db.prepare("DELETE FROM deliveries WHERE thread_id=?").run(thread);
      db.prepare("DELETE FROM run_jobs WHERE thread_id=?").run(thread);
      return;
    }
    const id = `fixture-run-${thread}`;
    const job = {
      id,
      scope: thread,
      kind: "chat",
      payload: { runner: "codex" },
      fingerprint: id,
      state: "running",
      dependencies: [],
      revision: 1,
      nextAt: STARTED,
      leaseUntil: LEASED_UNTIL,
      result: null,
      notificationId: `run:${id}`,
      notified: false,
    };
    db.prepare("INSERT INTO run_jobs(id,thread_id,record,started) VALUES(?,?,?,?)").run(
      id,
      thread,
      JSON.stringify(job),
      STARTED,
    );
    db.prepare(
      "INSERT INTO deliveries(request,thread_id,text,state) VALUES(?,?,?,'submitted')",
    ).run(`fixture-run-${thread}`, thread, "Build the release");
    db.prepare(
      "INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES(?,?,?,?,?)",
    ).run(thread, id, "mcp__t2e__task_result", '{"status":"completed"}', STARTED);
  } finally {
    db.close();
  }
}

test("Today greets with confirmation and running counts across every organization and keeps one conversation", async (t) => {
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations: { ...organizations, current: null } },
    visible: true,
  });
  const first = await project(app, "first-repo", "personal");
  const second = await project(app, "second-repo", "work");
  const mutate = (request) => app.backend.invoke("workspace_mutate", { request });
  const { id: waiting } = await mutate({
    kind: "newThread",
    space: first,
    title: "Confirm release notes",
  });
  await app.backend.invoke("workspace_run", {
    request: { id: waiting, request: "fixture-approval", text: "Fixture approval request" },
    options: { runner: "codex", model: "", effort: null },
  });
  const { id: running } = await mutate({
    kind: "newThread",
    space: second,
    title: "Build release",
  });
  const view = await app.restart();
  const greeting = await view.find(() => view.doc.querySelector(".t2e-message"), "T2E greeting");
  assert.ok(!view.doc.querySelector('[aria-label="오늘 기록 바로가기"]'));
  assert.ok(
    ![...view.doc.querySelectorAll("button")].some((b) => b.textContent.trim() === "알림함 보기"),
  );
  const speaker = greeting.querySelector("strong");
  assert.equal(speaker?.textContent.trim(), "티이");
  assert.equal(speaker?.querySelector("img")?.getAttribute("src"), "/brand/t2e-face-64.webp");
  assert.equal(speaker?.nextElementSibling?.tagName, "P");
  assert.ok(!view.doc.body.innerHTML.includes("momo-face"));
  const welcome = () => view.doc.querySelector(".today-welcome")?.textContent ?? "";
  await settle(view, () => welcome().includes("확인 필요 1 · 실행 중 0"), "started profile");
  seedRun(app, running);
  await settle(
    view,
    () =>
      welcome().includes("안녕하세요!") &&
      welcome().includes("확인이 필요한 일이 있어요.") &&
      welcome().includes("2개 프로젝트 · 확인 필요 1 · 실행 중 1"),
    "greeting with waiting and running summary",
  );
  const cards = () =>
    [...view.doc.querySelectorAll(".briefing-cards article")].map((a) => a.textContent);
  await settle(
    view,
    () => cards()[0]?.includes("Confirm release notes") && cards()[1]?.includes("실행 중"),
    "waiting card first",
  );
  assert.match(cards()[0], /Confirm release notes/);
  assert.match(cards()[0], /확인 필요/);
  assert.match(cards()[0], /요청 확인하기/);
  assert.match(cards()[1], /Build release/);
  assert.match(cards()[1], /실행 중/);
  await view.click("대화 이어가기");
  await view.find(
    () => view.doc.body.textContent.includes("작업 기록 1개"),
    "the conversation's activity record",
  );
  await view.click("오늘");
  await settle(
    view,
    () => cards()[1]?.includes("task_result"),
    "the running card names its last activity",
  );
  assert.match(cards()[1], /티투이 도구 · task_result/);
  assert.doesNotMatch(cards()[1], /mcp__/);
  seedRun(app, running, true);
  await view.click("프로젝트");
  await view.click("오늘");
  await settle(
    view,
    () => welcome().includes("확인 필요 1 · 실행 중 0"),
    "finished run leaves the running count",
  );
  await send(view, "오늘 할 일을 정리해 줘");
  await settle(
    view,
    () =>
      view.doc.querySelector(".today-conversation")?.textContent.includes("Local runner response"),
    "first Today reply",
  );
  await send(view, "그리고 내일 일정도");
  await settle(
    view,
    () =>
      view.doc.querySelector(".today-conversation")?.textContent.match(/Local runner response/g)
        ?.length === 2,
    "second Today reply in the same conversation",
  );
  const today = (
    await app.backend.invoke("workspace_query", { request: { kind: "rendererIndex" } })
  ).sessions.filter((s) => s.spaceKind === "today");
  assert.equal(today.length, 1);
  assert.equal(today[0].projectId, "today");
  assert.equal(
    app.backend.calls.filter(
      (c) => c.command === "workspace_run" && c.args.request.id === today[0].id,
    ).length,
    2,
  );
  await send(view, "/new");
  await view.find(
    () => view.doc.body.textContent.includes("오늘은 한 대화로 이어져요."),
    "single Today conversation notice",
  );
  const reopened = await app.restart();
  await reopened.click("오늘");
  await settle(
    reopened,
    () =>
      reopened.doc.querySelector(".today-conversation")?.textContent.includes("그리고 내일 일정도"),
    "Today conversation after restart",
  );
  assert.deepEqual(
    app.errors.filter(([command]) => /^(today_|workspace_)/.test(command)),
    [],
  );
});

test("an @mention in Today calls only the named bots to a meeting and shows both rounds with a summary", async (t) => {
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations: { ...organizations, current: null } },
    visible: true,
  });
  for (const name of ["Writer", "Review Lead", "Spare bot"])
    await app.backend.invoke("workspace_mutate", {
      request: { kind: "newBot", org: "personal", name },
    });
  const view = await app.restart();
  await view.click("봇");
  await settle(view, () => view.doc.body.textContent.includes("Spare bot"), "bot roster");
  await view.click("오늘");
  await send(view, "@Writer @{Review Lead} 제안서를 검토해 줘");
  const transcript = () => view.doc.querySelector(".today-conversation")?.textContent ?? "";
  await settle(
    view,
    () => transcript().match(/Local meeting response/g)?.length === 5,
    "two rounds from two bots and a summary",
  );
  assert.equal(transcript().match(/Writer/g)?.length >= 2, true);
  assert.ok(transcript().includes("Review Lead"));
  assert.ok(transcript().includes("회의 정리"));
  assert.ok(!transcript().includes("Spare bot"));
  assert.ok(view.doc.body.textContent.includes("전체 오늘로 돌아가기"));
  assert.equal(app.backend.calls.filter((c) => c.command === "today_dialogue").length, 1);
  assert.equal(app.backend.calls.filter((c) => c.command === "workspace_run").length, 0);
  const [dialogue] = app.backend.calls.filter((c) => c.command === "today_dialogue");
  assert.equal(dialogue.args.request.kind, "meeting");
  assert.equal(dialogue.args.request.organization, "personal");
});

test("Today starts project work from its project entry and hands a request to a project conversation", async (t) => {
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations: { ...organizations, current: null } },
    visible: true,
  });
  const site = await project(app, "site-repo", "personal");
  const requestId = randomUUID();
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      "사이트 문구 수정을 site-repo에 맡겨 줘": [
        { action: "bot_run", args: { projectId: site, prompt: "Update the site copy", requestId } },
      ],
    }),
  );
  const view = await app.restart();
  const h = ui(view);
  await view.click("오늘");
  await view.click("프로젝트 열기");
  await view.click("site-repo");
  const box = await view.find(
    () => view.doc.querySelector('textarea[aria-label="프로젝트 작업 요청"]:not(:disabled)'),
    "project composer",
  );
  h.type(box, "README 오타를 고쳐 줘");
  h.key(box, "Enter");
  const index = () => app.backend.invoke("workspace_query", { request: { kind: "rendererIndex" } });
  await settle(
    view,
    () =>
      app.backend.calls.some(
        (c) => c.command === "workspace_run" && c.args.request.text === "README 오타를 고쳐 줘",
      ),
    "project run from Today",
  );
  const started = (await index()).sessions.find((s) => s.title === "README 오타를 고쳐 줘");
  assert.equal(started.projectId, site);
  await view.click("오늘");
  await send(view, "사이트 문구 수정을 site-repo에 맡겨 줘");
  await settle(
    view,
    () =>
      view.doc.querySelector(".today-conversation")?.textContent.includes("Local runner response"),
    "Today reply after the hand-off",
  );
  const sessions = (await index()).sessions;
  const child = sessions.find((s) => s.title === "Update the site copy");
  const parent = sessions.find((s) => s.spaceKind === "today");
  assert.equal(child.projectId, site);
  const [relation] = await app.backend.invoke("workspace_query", {
    request: { kind: "relations", id: child.id },
  });
  assert.equal(relation.parent, parent.id);
  assert.equal(relation.request, requestId);
  await view.click("프로젝트");
  await settle(
    view,
    () => view.doc.body.textContent.includes("Update the site copy"),
    "handed-off conversation in the project",
  );
});

test("saved request drafts are listed in My work, open from quick search and move to a project without being sent", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "ko", guideFinished: true, chrome: {} },
  });
  await host.invoke("write_profile_section", {
    section: "organizations",
    value: { ...organizations, current: null },
  });
  await mkdir(join(host.root, "build-repo"));
  await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", path: join(host.root, "build-repo"), org: "personal" },
  });
  const saved = [
    {
      id: "saved-build",
      text: "Check tomorrow's build",
      org: "personal",
      agent: "Codex",
      createdAt: "2026-12-01T09:00:00.000Z",
      state: "draft",
    },
    {
      id: "saved-notes",
      text: "Archive last month's notes",
      org: "work",
      agent: "Claude Code",
      createdAt: "2026-12-02T09:00:00.000Z",
      state: "done",
    },
  ];
  const code = `localStorage.setItem("my-agent.tasks", ${JSON.stringify(JSON.stringify(saved))});\n${await desktopCode()}`;
  const view = mountDesktop(code, host, { events: true, visible: true });
  cleanup(t, () => view.close());
  const stored = () => JSON.parse(view.doc.defaultView.localStorage.getItem("my-agent.tasks"));
  await view.click("빠르게 찾기");
  await view.click("나의 작업");
  const list = () => view.doc.querySelector(".task-page")?.textContent ?? "";
  await view.find(
    () =>
      list().includes("Check tomorrow's build") && list().includes("Archive last month's notes"),
    "saved drafts",
  );
  const h = ui(view);
  h.mouse(await view.find(() => h.byText('[role="tab"]', "완료 표시"), "done filter"));
  await view.find(() => !list().includes("Check tomorrow's build"), "done filter applied");
  assert.ok(list().includes("Archive last month's notes"));
  h.mouse(await view.find(() => h.byText('[role="tab"]', "저장된 요청"), "draft filter"));
  await view.find(() => list().includes("Check tomorrow's build"), "draft filter applied");
  assert.ok(!list().includes("Archive last month's notes"));
  h.mouse(await view.find(() => h.byText('[role="tab"]', "전체"), "all filter"));
  await view.click("빠르게 찾기");
  h.type(
    await view.find(() => view.doc.querySelector('input[aria-label="검색어"]'), "search"),
    "tomorrow",
  );
  (
    await view.find(
      () =>
        [...view.doc.querySelectorAll(".search-results > *")].find((el) =>
          el.textContent.includes("Check tomorrow's build"),
        ),
      "saved draft search result",
    )
  ).click();
  await view.click("완료로 표시");
  await view.find(
    () => stored().find((row) => row.id === "saved-build")?.state === "done",
    "completion kept",
  );
  [...view.doc.querySelectorAll(".task-row")]
    .find((row) => row.textContent.includes("Check tomorrow's build"))
    .click();
  await view.click("다시 할 일로 표시");
  await view.find(
    () => stored().find((row) => row.id === "saved-build")?.state === "draft",
    "draft again",
  );
  [...view.doc.querySelectorAll(".task-row")]
    .find((row) => row.textContent.includes("Check tomorrow's build"))
    .click();
  await view.click("프로젝트에서 실행");
  await view.click("build-repo");
  await view.find(
    () =>
      view.doc.querySelector('textarea[aria-label="프로젝트 작업 요청"]')?.value ===
      "Check tomorrow's build",
    "draft placed in the project composer",
  );
  await view.click("빠르게 찾기");
  h.type(await view.find(() => view.doc.querySelector('input[aria-label="검색어"]'), "search"), "");
  await view.click("나의 작업");
  [
    ...(await view.find(
      () =>
        view.doc.querySelectorAll(".task-row").length === 2 &&
        view.doc.querySelectorAll(".task-row"),
      "rows",
    )),
  ]
    .find((row) => row.textContent.includes("Archive last month's notes"))
    .click();
  await view.click("요청 삭제");
  await view.find(() => !list().includes("Archive last month's notes"), "deleted draft");
  assert.deepEqual(
    stored().map((row) => row.id),
    ["saved-build"],
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 0);
});

test("Today queues Enter and followup controls while the current run's model settings are pending", async (t) => {
  const route = Promise.withResolvers();
  let loading = false;
  const app = await openApp(t, {
    language: "ko",
    visible: true,
    sections: { organizations: { ...organizations, current: null } },
    commands: {
      workspace_query: ({ request }, forward) => {
        if (request.kind !== "thread") return forward();
        loading = true;
        return route.promise;
      },
    },
  });
  const { view } = app;
  const h = ui(view);
  await view.click("오늘");
  try {
    await send(view, "Fixture long run: Today");
    await view.find(() => loading, "pending chat settings");
    const box = () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]:not(:disabled)');
    const input = await view.find(box, "active composer");
    h.type(input, "First followup");
    h.key(input, "Enter");
    const queued = () =>
      app.backend.calls.filter((c) => c.args.request?.kind === "queueSubmission");
    await view.find(() => queued().length === 1, "Enter while running");
    h.type(box(), "Second followup");
    await view.click("다음 차례에 보내기");
    await view.find(() => queued().length === 2, "followup control while running");
    const started = app.backend.calls.find((c) => c.command === "workspace_run");
    for (const { args } of queued()) {
      assert.equal(args.request.provider, started.args.options.runner);
      assert.equal(args.request.manualRunner, false);
    }
    assert.deepEqual(
      queued().map((c) => c.args.request.text),
      ["First followup", "Second followup"],
    );
    assert.equal(app.backend.calls.filter((c) => c.command === "workspace_run").length, 1);
  } finally {
    route.resolve({ lastRun: null });
  }
});

test("Today completes a single merged task in the journal and open threads without closing the drawer", async (t) => {
  const app = await openApp(t, { language: "ko", visible: true });
  await app.view.button("오늘");
  const id = randomUUID();
  const title = "Check draft";
  const date = "2026-01-05";
  await app.backend.invoke("mutate_app_record", {
    key: "journal",
    id,
    value: {
      id,
      title,
      date,
      kind: "todo",
      org: "personal",
      projectId: "",
      content: "",
      done: false,
    },
    expected: null,
  });
  const overview = () => app.backend.invoke("today_overview", { organization: null });
  assert.ok((await overview()).openThreads.some((item) => item.sourceId === id));
  const view = await app.restart();
  await view.click("오늘");
  const count = () =>
    view.doc.querySelector('.today-briefing-bar [aria-label="할 일 열기"] .count-badge');
  await view.find(() => count()?.textContent === "1", "one merged task");
  assert.ok(!view.doc.querySelector(".composer-drawer"));
  await view.click("할 일 열기");
  const panel = await view.find(
    () => view.doc.querySelector('.composer-drawer[aria-label="할 일"]'),
    "task drawer",
  );
  assert.equal(panel.querySelectorAll(".brief-row").length, 1);
  await view.click(`${title} 완료`);
  await view.find(() => !count() && !panel.querySelector(".brief-row"), "empty drawer");
  assert.ok(panel.isConnected);
  const records = await app.backend.invoke("read_app_data", { key: "journal" });
  assert.equal(records.find((entry) => entry.id === id)?.done, true);
  assert.ok(!(await overview()).openThreads.some((item) => item.sourceId === id));
});

test("Today opens with a closed drawer, shows the original and reads only the listed notices", async (t) => {
  const opened = [];
  const app = await openApp(t, {
    language: "ko",
    visible: true,
    commands: { chrome_open_url: (args) => opened.push(args.url) },
  });
  await app.view.button("오늘");
  await app.backend.invoke("inbox_action", {
    request: { kind: "sources", organization: "personal" },
  });
  const db = new DatabaseSync(join(app.root, "workspace.sqlite3"), { timeout: 5000 });
  try {
    const config = {
      name: "Fixture",
      service: "slack",
      connector: randomUUID(),
      revision: 1,
      readAction: "read",
      replyAction: "reply",
      target: "room",
      place: "room",
    };
    db.prepare(
      "INSERT INTO inbox_sources(id,org,name,config) VALUES('fixture','personal','Fixture',?)",
    ).run(JSON.stringify(config));
    db.exec(`INSERT INTO notices(inbox_source_id,external,sender,title,body,place,reply_target,attention,important,unread,at,url) VALUES
      ('fixture','n1','Sender','Action needed','Question','room','t1',1,1,1,unixepoch(),'https://fixture.invalid/1'),
      ('fixture','n3','Sender','More work','Reminder','room','t3',1,1,1,unixepoch(),'https://fixture.invalid/3'),
      ('fixture','n2','Sender','Other item','Update','room','',0,0,1,unixepoch(),'')`);
  } finally {
    db.close();
  }
  const view = await app.restart();
  const { doc } = view;
  const side = () => doc.querySelector(".important-notice-badge");
  await view.find(() => side()?.textContent === "2", "two unread");
  await view.click("오늘");
  const trigger = await view.button("알림 열기");
  assert.equal(trigger.textContent, "알림2");
  assert.ok(!doc.querySelector(".composer-drawer"));
  trigger.click();
  const panel = await view.find(
    () => doc.querySelector('.composer-drawer[aria-label="알림"]'),
    "drawer",
  );
  assert.match(panel.textContent, /Action needed/);
  assert.doesNotMatch(panel.textContent, /Other item/);
  const target = [...panel.querySelectorAll(".notice-chat-card")].find((card) =>
    card.textContent.includes("Action needed"),
  );
  target.querySelector('a[aria-label="원문 보기"]').click();
  await view.find(() => opened[0] === "https://fixture.invalid/1", "mock original");
  const action = (name) => target.querySelector(`button[aria-label="${name}"]`).click();
  action("답장하기");
  await view.find(() => doc.querySelector(".notice-reply-dialog textarea"), "reply editor");
  doc.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await view.find(() => !doc.querySelector(".notice-reply-dialog"), "reply cancelled");
  action("할 일 추가");
  await view.find(
    () => doc.querySelector(".notice-todo-dialog form input:not(:disabled)"),
    "task form",
  );
  await view.click("추가");
  await view.find(
    () => doc.querySelector(".notice-todo-saved") || !target.isConnected,
    "task saved",
  );
  if (doc.querySelector(".notice-todo-saved")) await view.click("닫기");
  await view.find(() => !doc.querySelector(".notice-todo-dialog"), "task saved and closed");
  const entries = await app.backend.invoke("read_app_data", { key: "journal" });
  assert.ok(entries.some((entry) => entry.title === "Action needed" && !entry.done));
  assert.equal(trigger.textContent, "알림1", "conversion updates unread counts before polling");
  assert.ok(!target.isConnected);
  assert.equal(side()?.textContent, "1");
  assert.ok(panel.isConnected);
  await view.click("모두 읽음");
  await view.find(
    () => !side() && !doc.querySelector(".notice-chat-card") && trigger.textContent === "알림",
    "read in both",
  );
  const unread = await app.backend.invoke("inbox_action", {
    request: {
      kind: "list",
      organization: "personal",
      search: "",
      unread: true,
      includeHidden: false,
      offset: 0,
    },
  });
  assert.deepEqual(
    unread.map((row) => row.title),
    ["Other item"],
  );
});
