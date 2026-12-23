import assert from "node:assert/strict";
import test from "node:test";
import {
  ask,
  conversationApp,
  dom,
  folder,
  nextFolder,
  problems,
  until,
} from "./conversation-helpers.mjs";

const directory = (app) => app.backend.invoke("read_profile_section", { section: "organizations" });

async function options(ui, prefix) {
  const trigger = await until(
    () =>
      ui
        .all('[role="combobox"]')
        .find((el) => (el.getAttribute("aria-label") ?? "").startsWith(prefix)),
    `${prefix} select`,
  );
  ui.key(trigger, "Enter");
  const shown = await until(() => {
    const rows = ui.all('[role="option"]').map((el) => el.textContent.trim());
    return rows.length ? rows : null;
  }, `${prefix} options`);
  ui.key(ui.all('[role="listbox"]')[0] ?? trigger, "Escape");
  await until(() => !ui.all('[role="option"]').length, `${prefix} closed`);
  return shown;
}

async function newOrganization(ui) {
  const trigger = await until(
    () => ui.all('[role="combobox"][aria-label="조직 태그"]')[0],
    "organization tag",
  );
  ui.key(trigger, "Enter");
  const item = await until(
    () => ui.all('[role="option"]').find((el) => el.textContent.trim() === "새 조직"),
    "새 조직 option",
  );
  item.click();
  return until(() => ui.all('input[aria-label="새 조직 이름"]')[0], "new organization name");
}

async function addProject(app, ui, name, choose) {
  const path = await folder(app, name);
  await nextFolder(app, path);
  await ui.click("프로젝트 추가");
  await ui.shows("프로젝트에 붙일 태그를 선택하세요.");
  await choose();
  await ui.click("폴더 선택");
  return until(async () => {
    const rows = await ask(app, { kind: "projects" });
    return rows.find((row) => row.path === path);
  }, `${name} connected`);
}

test("in All, a new project starts tagged Personal and can be tagged with another organization", async (t) => {
  const app = await conversationApp(t);
  const ui = dom(app.view);
  await ui.openProjects();
  const personal = await addProject(app, ui, "plain-notes", async () => {
    const trigger = await until(
      () => ui.all('[role="combobox"][aria-label="조직 태그"]')[0],
      "organization tag",
    );
    assert.equal(trigger.textContent.trim(), "Personal");
  });
  assert.equal(personal.org, "personal");
  const company = await addProject(app, ui, "company-site", () =>
    ui.choose("조직 태그", "Company"),
  );
  assert.equal(company.org, "company");
  assert.deepEqual(problems(app), []);
});

test("the project tag dialog creates an organization from a name, selects it, shows it everywhere, and Settings edits its name and color", async (t) => {
  const app = await conversationApp(t);
  const ui = dom(app.view);
  await ui.openProjects();
  const project = await addProject(app, ui, "studio-site", async () => {
    const name = await newOrganization(ui);
    ui.type(name, "Studio");
    await ui.click("조직 만들기");
    await until(
      () => ui.all('[role="combobox"][aria-label="조직 태그"]')[0]?.textContent.trim() === "Studio",
      "Studio selected",
    );
  });
  const saved = await directory(app);
  const studio = saved.organizations.find((row) => row.name === "Studio");
  assert.ok(studio, "the organization is saved in the profile");
  assert.equal(studio.color, "#ad714c", "the color is assigned automatically");
  assert.equal(project.org, studio.id);
  await ui.shows(`Studio · ${project.path}`);

  ui.w.location.hash = "vault";
  assert.ok((await options(ui, "조직 태그")).includes("Studio"), "other organization tags list it");

  ui.w.location.hash = "connections";
  const tab = await until(
    () => ui.all('[role="tab"]').find((el) => el.textContent.trim() === "조직"),
    "organizations tab",
  );
  tab.dispatchEvent(new ui.w.MouseEvent("mousedown", { bubbles: true, button: 0 }));
  await ui.click("Studio 편집");
  const name = await until(
    () => ui.all("label").find((el) => el.firstChild?.textContent.trim() === "조직 이름")?.control,
    "name field",
  );
  ui.type(name, "Studio Lab");
  const color = ui.all('input[type="color"]')[0];
  ui.type(color, "#123456");
  await ui.click("변경 저장");
  const edited = await until(async () => {
    const rows = (await directory(app)).organizations;
    const row = rows.find((r) => r.id === studio.id);
    return row?.name === "Studio Lab" ? row : null;
  }, "edited organization");
  assert.equal(edited.color, "#123456");
  assert.equal((await directory(app)).organizations.length, 3);
  ui.w.location.hash = "projects";
  await ui.shows(`Studio Lab · ${project.path}`);
  assert.deepEqual(
    problems(app).filter(
      ([command]) => !["connector_catalog", "workspace_project_folder"].includes(command),
    ),
    [],
  );
});

test("a duplicate name in the tag dialog keeps the dialog open with a plain error and creates nothing", async (t) => {
  const app = await conversationApp(t);
  const ui = dom(app.view);
  await ui.openProjects();
  await ui.click("프로젝트 추가");
  const name = await newOrganization(ui);
  ui.type(name, "Company");
  await ui.click("조직 만들기");
  await ui.shows("이미 사용 중인 조직 이름이에요.");
  assert.equal((await directory(app)).organizations.length, 2);
  await ui.click("취소");
  assert.equal(
    ui.all('[role="combobox"][aria-label="조직 태그"]')[0]?.textContent.trim(),
    "Personal",
  );
});
