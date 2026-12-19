import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { botApp, helpers, screen, until } from "./bot-helpers.mjs";
import { nextFolder } from "./conversation-helpers.mjs";
import { cleanup } from "./fixture-host.mjs";

test("a bot creates its project at once beside an existing folder and leaves chat files in place", async (t) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "project-home-")));
  cleanup(t, () => rm(home, { recursive: true, force: true }));
  const taken = join(home, "T2E", "personal", "album");
  await mkdir(taken, { recursive: true });
  await writeFile(join(taken, "keep.txt"), "keep");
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
    "여러 장 만들어 줘": [
      { action: "start_project", args: { action: "create", name: "Album", requestId: "album" } },
    ],
  });
  await s.say(box, "여러 장 만들어 줘");
  const chosen = join(home, "T2E", "personal", "album-2");
  const project = await until(
    async () => (await h.ask({ kind: "projects" })).find((p) => p.path === chosen),
    "project created next to the taken folder",
  );
  assert.equal(project.org, "personal");
  assert.ok(!s.doc().querySelector(".approval-card"));
  assert.equal(await readFile(join(taken, "keep.txt"), "utf8"), "keep");
  assert.equal(await readFile(join(old, "frame.png"), "utf8"), "frame");
  const settings = await app.backend.invoke("workspace_project_folder", {
    request: { org: "personal" },
  });
  assert.equal(settings.path, join(home, "T2E", "personal"));
});

test("choosing an organization default in settings changes where the bot creates the next project", async (t) => {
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
  await nextFolder(app, parent);
  await s.click("Personal 기본 폴더 변경", () => row);
  await until(
    () => row.textContent.includes(parent.replace(/^\/Users\/[^/]+(?=\/|$)/u, "~")),
    "saved parent",
  );
  await h.tools({
    "새 폴더 만들어 줘": [
      { action: "start_project", args: { action: "create", name: "Pages", requestId: "pages" } },
    ],
  });
  const box = await s.openBot("Maker");
  await s.say(box, "새 폴더 만들어 줘");
  const project = await until(
    async () => (await h.ask({ kind: "projects" })).find((p) => p.path === join(parent, "pages")),
    "project in the chosen default folder",
  );
  assert.equal(project.org, "personal");
  assert.ok(!s.doc().querySelector(".approval-card"));
});
