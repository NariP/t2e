import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { botApp, helpers, screen, until } from "./bot-helpers.mjs";
import { nextFolder } from "./conversation-helpers.mjs";
import { cleanup } from "./fixture-host.mjs";

test("the project approval card previews a collision and moves existing files only on confirmation", async (t) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "project-home-")));
  cleanup(t, () => rm(home, { recursive: true, force: true }));
  const folder = join(home, "chosen");
  await mkdir(join(folder, "album"), { recursive: true });
  const app = await botApp(t, {
    env: { HOME: home },
  });
  const h = helpers(app);
  const s = screen(app);
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Maker" })).id;
  const box = await s.openBot("Maker");
  const chat = await until(
    async () => (await h.index()).sessions.find((x) => x.projectId === bot),
    "bot chat",
  );
  const old = join(app.root, "agent-home", chat.id, "scenes");
  await mkdir(old, { recursive: true });
  await writeFile(join(old, "frame.png"), "frame");
  await h.tools({
    "여러 장 만들어 줘": [{ action: "start_project", args: { action: "create", name: "Album" } }],
  });
  await s.say(box, "여러 장 만들어 줘");
  await s.shows("지금 파일도 옮기기");
  const card = () => s.doc().querySelector(".approval-card");
  assert.match(card().textContent, /scenes/);
  assert.ok(card().textContent.includes(join(home, "T2E", "personal", "album")));
  await nextFolder(app, folder);
  await s.click("위치 변경", card);
  const chosen = join(folder, "album-2");
  await s.shows(chosen);
  card().querySelector('[role="checkbox"]').click();
  assert.deepEqual(await h.ask({ kind: "projects" }), []);
  await s.click("이번만 허용", card);
  const project = await until(
    async () => (await h.ask({ kind: "projects" })).find((p) => p.path === chosen),
    "project in the selected folder",
  );
  assert.equal(project.org, "personal");
  assert.equal(await readFile(join(chosen, "scenes", "frame.png"), "utf8"), "frame");
  assert.equal(await realpath(join(old, "frame.png")), join(chosen, "scenes", "frame.png"));
  const settings = await app.backend.invoke("workspace_project_folder", {
    request: { org: "personal" },
  });
  assert.equal(settings.path, join(home, "T2E", "personal"));
});

test("choosing an organization default in settings changes the next creation card", async (t) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "folder-home-")));
  cleanup(t, () => rm(home, { recursive: true, force: true }));
  const parent = join(home, "studio");
  await mkdir(parent);
  const app = await botApp(t, { env: { HOME: home } });
  const h = helpers(app);
  const s = screen(app);
  await h.act({ kind: "newBot", org: "personal", name: "Maker" });
  s.w().location.hash = "connections";
  const tab = await until(
    () => s.all('[role="tab"]').find((el) => el.textContent.trim() === "조직"),
    "organizations tab",
  );
  tab.dispatchEvent(new (s.w().MouseEvent)("mousedown", { bubbles: true, button: 0 }));
  const row = (await s.button("Personal 편집")).closest(".settings-row");
  await s.click("기본 폴더", () => row);
  await nextFolder(app, parent);
  await s.click("폴더 변경", () => row);
  await until(() => row.textContent.includes(parent), "saved parent");
  await h.tools({
    "새 폴더 만들어 줘": [{ action: "start_project", args: { action: "create", name: "Pages" } }],
  });
  const box = await s.openBot("Maker");
  await s.say(box, "새 폴더 만들어 줘");
  await s.shows(join(parent, "pages"));
  await s.click("거절", () => s.doc().querySelector(".approval-card"));
  await until(() => !s.doc().querySelector(".approval-card"), "creation request dismissed");
  assert.deepEqual(await h.ask({ kind: "projects" }), []);
});
