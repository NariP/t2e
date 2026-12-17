import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  ask,
  conversationApp,
  dom,
  folder,
  nextFolder,
  organizations,
  problems,
  until,
} from "./conversation-helpers.mjs";

test("a folder connected with an organization tag is listed under that organization; removing it keeps the folder and its conversations and reconnecting the folder brings them back", async (t) => {
  const app = await conversationApp(t);
  const path = await folder(app, "sample-app");
  await nextFolder(app, path);
  let view = app.view;
  let ui = dom(view);
  await ui.openProjects();
  await ui.click("프로젝트 추가");
  await ui.choose("조직 태그", "Company");
  await ui.click("폴더 선택");
  const [project] = await until(async () => {
    const rows = await ask(app, { kind: "projects" });
    return rows.length ? rows : null;
  }, "connected project");
  assert.deepEqual(
    { name: project.name, org: project.org, path: project.path },
    { name: "sample-app", org: "company", path },
  );
  await ui.shows(`Company · ${path}`);
  await ui.button(`${project.name} Finder에서 열기`);
  await ui.send("Summarize the project");
  await ui.shows("Local runner response");
  const [thread] = await ask(app, {
    kind: "threads",
    space: project.id,
    search: "",
    archived: false,
  });
  assert.equal(thread.title, "Summarize the project");

  await ui.click("sample-app 프로젝트 제거");
  await ui.shows("실제 폴더와 대화 기록은 남아요");
  await ui.click("프로젝트 제거");
  await until(async () => (await ask(app, { kind: "projects" })).length === 0, "project removed");
  await until(
    () => !ui.all(".project-nav-project").some((el) => el.textContent === "sample-app"),
    "project gone from the list",
  );
  await access(path);
  assert.equal(await readFile(join(path, "README.md"), "utf8"), "sample project\n");
  const kept = await ask(app, { kind: "threads", space: project.id, search: "", archived: false });
  assert.deepEqual(
    kept.map((row) => row.id),
    [thread.id],
    "the conversation stays stored",
  );

  await ui.click("프로젝트 추가");
  await ui.choose("조직 태그", "Company");
  await ui.click("폴더 선택");
  const [again] = await until(async () => {
    const rows = await ask(app, { kind: "projects" });
    return rows.length ? rows : null;
  }, "reconnected project");
  assert.equal(again.id, project.id, "the same folder restores the same project");
  view = await app.restart();
  ui = dom(view);
  await ui.openProjects();
  await ui.openSession("Summarize the project");
  await ui.shows("Local runner response");
  assert.deepEqual(problems(app), []);
});

test("with an organization selected, adding a project opens the folder picker at once and tags the folder with that organization", async (t) => {
  const app = await conversationApp(t, {
    organizations: { ...organizations, current: "company" },
  });
  const path = await folder(app, "company-site");
  await nextFolder(app, path);
  const view = app.view;
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("프로젝트 추가");
  const [project] = await until(async () => {
    const rows = await ask(app, { kind: "projects" });
    return rows.length ? rows : null;
  }, "connected project");
  assert.deepEqual([project.org, project.path], ["company", path]);
  assert.ok(!ui.text().includes("프로젝트에 붙일 태그를 선택하세요."), "no tag dialog");
  await ui.shows(`Company · ${path}`);
  await ui.button(`${project.name} Finder에서 열기`);
  assert.deepEqual(problems(app), []);
});
