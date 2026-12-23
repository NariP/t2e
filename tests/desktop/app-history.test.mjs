import assert from "node:assert/strict";
import test from "node:test";
import {
  act,
  ask,
  conversationApp,
  dom,
  folder,
  settledRender,
  until,
} from "./conversation-helpers.mjs";

test("desktop history restores bot and project drafts, reading position and split focus", async (t) => {
  const app = await conversationApp(t);
  await act(app, { kind: "newBot", org: "personal", name: "Synthetic Helper" });
  const path = await folder(app, "sample");
  await act(app, { kind: "connectProject", org: "personal", path });
  const view = await app.restart();
  const ui = dom(view);
  const header = await until(() => view.doc.querySelector(".topbar"), "header");
  const back = header.querySelector('[aria-label="뒤로 가기"]');
  const forward = header.querySelector('[aria-label="앞으로 가기"]');
  assert.ok(back?.disabled && forward?.disabled, "initial history controls are disabled");
  await ui.click("봇");
  const bot = await until(
    () => ui.all("button").find((b) => b.textContent.includes("Synthetic Helper") && !b.disabled),
    "bot",
  );
  bot.click();
  const box = () => view.doc.querySelector(".bot-chat-pane textarea");
  ui.type(await until(box, "bot composer"), "bot draft");
  await ui.openProjects();
  await ui.click("sample");
  await ui.send("project message");
  await ui.shows("Local runner response");
  ui.type(await ui.composer(), "project draft");
  const transcript = () => view.doc.querySelector(".desk-pane.focused .work-transcript");
  const feed = await until(transcript, "transcript");
  Object.defineProperties(feed, { scrollHeight: { value: 1600 }, clientHeight: { value: 400 } });
  feed.scrollTop = 236;
  feed.dispatchEvent(new ui.w.Event("scroll"));
  await ui.click("연결 및 설정");
  for (const name of ["terminal-panel", "browser-workspace"]) {
    const panel = view.doc.createElement("div");
    panel.className = name;
    const input = view.doc.createElement("input");
    panel.append(input);
    view.doc.body.append(panel);
    input.focus();
    assert.ok(ui.key(input, "[", { metaKey: true }));
    panel.remove();
  }
  back.click();
  assert.equal((await ui.composer()).value, "project draft");
  await until(() => transcript()?.scrollTop === 236, "restored reading position", 3000);
  ui.key(ui.w, "[", { metaKey: true });
  await until(() => box()?.value === "bot draft", "restored bot draft", 3000);
  ui.key(ui.w, "]", { metaKey: true });
  await until(transcript, "forward to project", 3000);
  assert.equal((await ui.composer()).value, "project draft");
  ui.key(ui.w, "d", { metaKey: true });
  const panes = () => ui.all(".desk-pane");
  await until(() => panes().length === 2, "split");
  const geometry = () => panes().map((p) => [p.dataset.deskPane, p.style.cssText]);
  const original = geometry();
  assert.ok(forward.disabled);
  back.click();
  await until(() => panes()[0]?.classList.contains("focused"), "left pane", 3000);
  assert.deepEqual(geometry(), original);
  forward.click();
  await until(() => panes()[1]?.classList.contains("focused"), "right pane", 3000);
  assert.deepEqual(geometry(), original);
  await settledRender(view, ask(app, { kind: "rendererIndex" }));
  const restarted = await app.restart();
  const fresh = await until(() => restarted.doc.querySelector(".topbar"), "fresh header");
  assert.ok(fresh.querySelector('[aria-label="뒤로 가기"]').disabled);
});

test("a settings link and a tab change each create one visit, while repeated links and search do not", async (t) => {
  const app = await conversationApp(t);
  const ui = dom(app.view);
  await until(() => ui.w.location.hash === "#today", "initial home");
  await ui.openProjects();
  const search = await until(
    () => app.view.doc.querySelector('input[aria-label="프로젝트·대화 검색"]'),
    "search",
  );
  ui.type(search, "example");
  const open = () =>
    ui.w.dispatchEvent(new ui.w.CustomEvent("t2e-settings-tab", { detail: "agents" }));
  const selected = (name) =>
    until(
      () =>
        ui
          .all('[aria-label="설정 종류"] [aria-selected="true"]')
          .some((el) => el.textContent === name),
      name,
      3000,
    );
  open();
  await selected("AI · 프로필");
  open();
  const tab = await ui.button("일반");
  tab.dispatchEvent(new ui.w.MouseEvent("mousedown", { bubbles: true, button: 0 }));
  await selected("일반");
  await ui.click("뒤로 가기");
  await selected("AI · 프로필");
  await ui.click("뒤로 가기");
  await until(() => app.view.doc.querySelector(".project-nav-list"), "project menu", 3000);
  await ui.click("뒤로 가기");
  await until(() => ui.w.location.hash === "#today", "today", 3000);
  await ui.click("앞으로 가기");
  await until(() => app.view.doc.querySelector(".project-nav-list"), "project menu again", 3000);
  await ui.click("앞으로 가기");
  await selected("AI · 프로필");
});

test("a removed project and a deleted conversation are skipped in both directions", async (t) => {
  const app = await conversationApp(t);
  const connect = async (name) =>
    act(app, { kind: "connectProject", org: "personal", path: await folder(app, name) });
  const removed = await connect("discard");
  const kept = await connect("keep");
  for (const [space, title] of [
    [removed.id, "Disconnected"],
    [kept.id, "Discarded"],
    [kept.id, "Remaining"],
  ]) {
    await act(app, { kind: "newThread", space, title });
  }
  const view = await app.restart();
  const ui = dom(view);
  await until(() => ui.w.location.hash === "#today", "initial home");
  await ui.openProjects();
  for (const title of ["Disconnected", "Discarded", "Remaining"]) {
    await ui.openSession(title);
    await until(
      () =>
        view.doc
          .querySelector(".desk-pane.focused .session-pane-heading")
          ?.textContent.includes(title),
      title,
      3000,
    );
  }
  await ui.click("discard 프로젝트 제거");
  await ui.click("프로젝트 제거");
  await until(
    () => !ui.all(".project-nav-project").some((b) => b.textContent.includes("discard")),
    "project removed",
  );
  await ui.click("Discarded 보관");
  await ui.click("보관한 대화");
  const select = await until(
    () => view.doc.querySelector('label.archive-session-checkbox [role="checkbox"]'),
    "archived item",
  );
  select.click();
  await ui.click("선택 삭제 (1)");
  await ui.click("1개 삭제");
  await until(() => !view.doc.querySelector("label.archive-session-checkbox"), "chat deleted");
  await ui.click("뒤로 가기");
  await until(() => ui.w.location.hash === "#today", "past deleted destinations", 3000);
  await ui.click("앞으로 가기");
  await until(
    () =>
      view.doc
        .querySelector(".desk-pane.focused .session-pane-heading")
        ?.textContent.includes("Remaining"),
    "remaining chat",
    3000,
  );
});

test("an incoming link to today's open conversation keeps its draft without duplicating the visit", async (t) => {
  const app = await conversationApp(t);
  const ui = dom(app.view);
  const composer = () =>
    app.view.doc.querySelector('textarea[aria-label="T2E에게 요청"]:not(:disabled)');
  ui.type(await until(composer, "today composer"), "example request");
  await ui.click("요청 보내기");
  await ui.shows("Local runner response");
  const { sessions } = await app.backend.invoke("workspace_query", {
    request: { kind: "rendererIndex" },
  });
  const thread = sessions.find((s) => s.spaceKind === "today");
  assert.ok(thread);
  ui.type(composer(), "unfinished");
  ui.w.dispatchEvent(
    new ui.w.CustomEvent("t2e-assistant-resume", { detail: { sessionId: thread.id } }),
  );
  await settledRender(app.view, ask(app, { kind: "rendererIndex" }));
  assert.equal(composer()?.value, "unfinished");
  const back = app.view.doc.querySelector('.topbar [aria-label="뒤로 가기"]');
  assert.ok(back.disabled);
  await ui.click("연결 및 설정");
  back.click();
  await until(() => composer()?.value === "unfinished", "today draft", 3000);
});

test("revisiting the project menu from before the first selection never opens an extra split", async (t) => {
  const app = await conversationApp(t);
  await act(app, { kind: "connectProject", org: "personal", path: await folder(app, "original") });
  const view = await app.restart();
  const ui = dom(view);
  await until(() => ui.w.location.hash === "#today", "home");
  await ui.openProjects();
  await ui.click("연결 및 설정");
  await until(() => ui.w.location.hash === "#connections", "settings");
  await ui.openProjects();
  await ui.click("original");
  ui.type(await ui.composer(), "pending");
  await ui.click("뒤로 가기");
  await until(() => ui.w.location.hash === "#connections", "settings again", 3000);
  await ui.click("뒤로 가기");
  await until(
    () => view.doc.querySelector(".desk-pane.focused textarea"),
    "project workspace",
    3000,
  );
  assert.equal(ui.all(".desk-pane").length, 1);
  assert.equal((await ui.composer()).value, "pending");
});

test("an old creative link opens the generation panel on Today from another page", async (t) => {
  const app = await conversationApp(t);
  const ui = dom(app.view);
  const panel = () =>
    ui.all('#workbench-panel [role="tab"]').some((tab) => tab.textContent.includes("생성 현황"));
  ui.w.location.hash = "skills";
  await until(() => app.view.doc.querySelector("main.page-skills"), "skills page");
  ui.w.location.hash = "studio";
  await until(() => app.view.doc.querySelector("main.page-home"), "Today");
  await until(panel, "generation panel", 5000);
});
