import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ui as panels } from "./addon-helpers.mjs";
import {
  conversationApp,
  dom,
  ledger,
  problems,
  projectWith,
  until,
} from "./conversation-helpers.mjs";

const repository = "https://private.example.invalid/sketchbook.git";
const plan = (app, tools) =>
  writeFile(join(app.root, "fixture-runner-tools.json"), JSON.stringify(tools));
const library = (app, request) => app.backend.invoke("artifact_library", { request });
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const installed = async (app) =>
  (await library(app, { op: "list", context: null })).filter((item) => item.origin !== null);
const button = (root, name) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === name);
const rows = (root) =>
  [...root.querySelectorAll('[aria-label="내용"] dt')].map((dt) => [
    dt.textContent,
    dt.nextElementSibling.textContent,
  ]);
const drafts = (view) => [...view.doc.querySelectorAll('[aria-label="애드온 초안"]')];
const draft = (view, text) =>
  until(
    () =>
      drafts(view).find(
        (found) => found.querySelector('[aria-label="내용"]') && found.textContent.includes(text),
      ),
    `draft card with ${text}`,
  );
const frameIn = (root) => root?.querySelector("iframe.addon-frame");
const menuItems = async (view, h) => {
  const trigger = view.doc.querySelector('button[aria-label="화면 도구 더 보기"]');
  if (!trigger) return [];
  h.key(trigger, "Enter");
  const menu = await view.find(() => view.doc.querySelector('[role="menu"]'), "header menu");
  const names = [...menu.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent.trim());
  h.key(menu, "Escape");
  await view.find(() => !view.doc.querySelector('[role="menu"]'), "header menu closed");
  return names;
};

async function openProject(app, name = "sample-app") {
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click(name);
  return { view, ui, h: panels(view) };
}

async function save(card, done = "원본으로 저장했어요") {
  button(card, "저장").click();
  await until(() => card.textContent.includes(done), "saved card");
}

async function exportFrom(card) {
  button(card, "내보내기").click();
  const folder = await until(
    () => card.textContent.match(/내보낸 폴더: (.+?)$/m)?.[1],
    "exported folder",
  );
  return folder.trim();
}

async function installSettings(view, card) {
  button(card, "애드온 설치 열기").click();
  return view.find(() => view.doc.querySelector('[aria-label="직접 설치"]'), "add-on settings");
}

async function previewDetails(view) {
  const preview = await view.find(
    () => view.doc.querySelector('[aria-label="설치 전 확인"]'),
    "install preview",
  );
  return Object.fromEntries(
    [...preview.querySelectorAll("dl > div")].map((row) => [
      row.querySelector("dt").textContent,
      row.querySelector("dd").textContent,
    ]),
  );
}

async function install(view) {
  await view.click("설치");
  await view.find(() => !view.doc.querySelector('[aria-label="설치 전 확인"]'), "installed");
}

async function pickFolder(app, view, folder) {
  const picked = join(app.root, "fixture-package");
  await rm(picked, { recursive: true, force: true });
  await symlink(folder, picked);
  await view.click("폴더 열기");
  return previewDetails(view);
}

function standIn(app) {
  const folder = join(app.root, "fixture-private-repository");
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
      { cwd: folder, encoding: "utf8" },
    ).trim();
  return {
    folder,
    async publish(message, change) {
      const first = !(await readdir(folder).catch(() => null));
      if (first) {
        await mkdir(folder, { recursive: true });
        git("init", "-q");
      }
      await change(folder);
      git("add", "-A");
      git("commit", "-q", "-m", message);
      const commit = git("rev-parse", "HEAD");
      await writeFile(join(app.root, "fixture-private-revision"), commit);
      await writeFile(join(app.root, "fixture-private-permission"), "granted");
      return commit;
    },
  };
}

const copyPackage = (exported) => async (folder) => {
  await rm(join(folder, "panels"), { recursive: true, force: true });
  await cp(join(exported, "artifact.json"), join(folder, "artifact.json"));
  await cp(join(exported, "panels"), join(folder, "panels"), { recursive: true });
};

async function checkRepository(view) {
  await view.field("Git 주소", repository);
  await view.click("저장소 확인");
}

const listAddon = (overrides = {}) => ({
  manifest: {
    schemaVersion: 1,
    packageId: "reading-list",
    name: "Reading list",
    version: "1.0.0",
    kind: "addon",
    panels: [{ id: "list", title: "Reading list", entry: "panels/list.json" }],
    headers: [{ id: "open", title: "Reading list", panel: "list", placement: "menu" }],
    scripts: [],
    ...overrides,
  },
  files: { "panels/list.json": { type: "list", items: ["First book", "Second book"] } },
});

const muse = (menu, version = "1.0.0") => ({
  manifest: {
    schemaVersion: 1,
    packageId: "muse",
    name: "Muse",
    version,
    kind: "addon",
    panels: [{ id: "muse", title: "Muse", entry: "panels/muse.json" }],
    headers: [{ id: "open", title: menu, panel: "muse", placement: "menu" }],
    scripts: [],
  },
  files: { "panels/muse.json": { type: "list", items: ["First idea", "Second idea"] } },
});

test("AC-23 a list add-on asked for in chat is saved, exported, installed from that exported folder through the add-on install flow, and its header menu item opens the one tab that shows the list", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const request = "사이드패널 탭에 목록을 보여주고 헤더 메뉴에서 여는 애드온 만들어 줘";
  await plan(app, { [request]: [{ action: "addon_draft", args: listAddon() }] });
  const { view, ui, h } = await openProject(app);

  await ui.send(request);
  const card = await draft(view, "Reading list 1.0.0");
  assert.deepEqual(rows(card), [
    ["화면", "Reading list"],
    ["헤더", "Reading list (메뉴)"],
  ]);
  assert.deepEqual(await installed(app), [], "a draft installs nothing");
  await save(card);
  const exported = await exportFrom(card);
  assert.deepEqual(await installed(app), [], "exporting installs nothing");
  assert.ok(!(await menuItems(view, h)).includes("Reading list"));

  await installSettings(view, card);
  const details = await pickFolder(app, view, exported);
  assert.equal(details.출처, `로컬 폴더 · ${await realpath(exported)}`);
  assert.equal(details.버전, "1.0.0");
  assert.equal(details.화면, "Reading list");
  assert.equal(details.헤더, "Reading list (메뉴)");
  await install(view);
  const copies = await installed(app);
  assert.deepEqual(
    copies.map((item) => [item.origin, item.bundle]),
    [[`local:${await realpath(exported)}`, listAddon()]],
  );
  const [original] = (
    await library(app, { op: "list", context: { organization: "personal", project } })
  ).filter((item) => item.origin === null);
  assert.notEqual(copies[0].id, original.id, "the installed copy is separate from the original");

  await h.headerMenu("Reading list");
  await view.find(() => h.tabs().includes("Reading list"), "installed tab");
  const body = h.activeBody();
  assert.equal(body.getAttribute("aria-label"), "Reading list");
  assert.match(
    frameIn(body).getAttribute("srcdoc"),
    /<ul><li>First book<\/li><li>Second book<\/li><\/ul>/,
  );
  await h.headerMenu("Reading list");
  await view.find(() => h.activeBody()?.getAttribute("aria-label") === "Reading list", "same tab");
  assert.deepEqual(
    h.tabs().filter((name) => name === "Reading list"),
    ["Reading list"],
    "the menu opens the same tab instead of a second one",
  );
  assert.deepEqual(problems(app), []);
});

test("AC-23 an add-on draft whose panel entry path has no file is refused by the creation tool, the conversation names that path, shows no draft card and saves nothing", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const request = "목록 애드온 만들어 줘";
  const broken = listAddon({
    panels: [{ id: "list", title: "Reading list", entry: "panels/lists.json" }],
  });
  await plan(app, { [request]: [{ action: "addon_draft", args: broken }] });
  const { view, ui } = await openProject(app);

  await ui.send(request);
  await ui.shows("Local runner response");
  await ui.shows("addon_draft: Missing package entry: panels/lists.json");
  const results = await until(async () => {
    const found = await ledger(app, "fixture-runner-tool-results.jsonl");
    return found.length ? found : null;
  }, "tool result");
  assert.deepEqual(
    results.map((row) => [row.action, row.result]),
    [["addon_draft", { error: "Missing package entry: panels/lists.json" }]],
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(view.doc.querySelectorAll('[aria-label$=" 초안"]').length, 0, "no draft card");
  assert.deepEqual(
    await library(app, { op: "list", context: { organization: "personal", project } }),
    [],
    "nothing was saved or installed",
  );
  assert.deepEqual(problems(app), []);
});

test("AC-23 an add-on with no screen goes through the same chat draft, save, export and folder install, shows no tab or header entry, and its registered action runs from the installed copy", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const connector = await library(app, {
    op: "create",
    requestId: "3b0e6f1a-7c42-4d9e-8a15-6f2d9c4b7e31",
    bundle: {
      manifest: {
        schemaVersion: 1,
        packageId: "6c1b9f24-8d3e-4f7a-b2c5-91e0d4a7f3b8",
        name: "Sample records",
        version: "1.0.0",
        kind: "connector",
        baseUrl: "https://records.example.invalid",
        actions: [{ id: "list", title: "List records", operation: "read", path: "/records" }],
      },
      files: {},
    },
    context: { organization: "personal" },
  });
  const quiet = {
    manifest: {
      schemaVersion: 1,
      packageId: "quiet-sync",
      name: "Quiet sync",
      version: "1.0.0",
      kind: "addon",
      panels: [],
      headers: [],
      scripts: ["scripts/sync.json"],
    },
    files: {
      "scripts/sync.json": {
        type: "steps",
        steps: ["Sync records"],
        calls: [{ connector: connector.id, revision: connector.revision, action: "list" }],
      },
    },
  };
  const request = "화면 없이 기록만 동기화하는 애드온 만들어 줘";
  await plan(app, { [request]: [{ action: "addon_draft", args: quiet }] });
  const { view, ui, h } = await openProject(app);

  await ui.send(request);
  const card = await draft(view, "Quiet sync 1.0.0");
  assert.deepEqual(rows(card), [["동작", "Sync records"]]);
  assert.ok(!card.querySelector("iframe"), "there is no screen to preview");
  await save(card);
  const exported = await exportFrom(card);
  assert.deepEqual((await json(join(exported, "artifact.json"))).scripts, ["scripts/sync.json"]);

  const direct = await installSettings(view, card);
  const details = await pickFolder(app, view, exported);
  assert.equal(details.출처, `로컬 폴더 · ${await realpath(exported)}`);
  assert.equal(details.화면, "없음");
  assert.equal(details.헤더, "없음");
  assert.equal(details.동작, "Sync records · 커넥터 동작 list");
  await install(view);
  const [copy] = await installed(app);
  assert.deepEqual(copy.bundle, quiet);
  const listed = await view.find(
    () =>
      [...view.doc.querySelectorAll('[aria-label="설치한 애드온"] li')].find((li) =>
        ["Quiet sync", "1.0.0"].every((part) => li.textContent.includes(part)),
      ),
    "installed row",
  );
  assert.equal(listed.querySelectorAll("button").length, 0, "nothing to open");
  assert.ok(direct.isConnected);
  assert.ok(!(await menuItems(view, h)).includes("Quiet sync"));
  assert.deepEqual(h.tabs(), []);

  const base = {
    id: copy.id,
    revision: copy.revision,
    context: { organization: "personal" },
    entry: "scripts/sync.json",
    accounts: {},
  };
  const review = await app.backend.invoke("artifact_script", {
    request: { op: "review", ...base },
  });
  const run = await app.backend.invoke("artifact_script", {
    request: { op: "run", ...base, ticket: review.ticket, runId: review.runId },
  });
  assert.deepEqual([run.completed, run.total, run.error ?? null], [1, 1, null]);
  assert.deepEqual(
    (await ledger(app, "fixture-connector-calls.jsonl")).map((call) => call.url),
    ["https://records.example.invalid/records"],
  );
  assert.deepEqual(problems(app), []);
});

test("AC-26 a chat-made Muse tab is previewed, exported and installed from the private Git stand-in; a menu rename asked in chat shows on the card while the exported and installed copies keep the old name until export and update, and a later version without its entry file fails on update while the tab still opens", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const scope = { organization: "personal", project };
  const repo = standIn(app);
  const installedCopy = join(app.root, "addons", "muse");
  const menuName = async (folder) => (await json(join(folder, "artifact.json"))).headers[0].title;
  await plan(app, { "뮤즈 탭 만들어 줘": [{ action: "addon_draft", args: muse("Muse") }] });
  const { view, ui, h } = await openProject(app);

  await ui.send("뮤즈 탭 만들어 줘");
  const first = await draft(view, "Muse 1.0.0");
  assert.match(
    first.querySelector('iframe[title="Muse 미리보기"]').getAttribute("srcdoc"),
    /First idea/,
  );
  assert.deepEqual(rows(first)[1], ["헤더", "Muse (메뉴)"]);
  await save(first);
  const exported = await exportFrom(first);
  assert.equal(await menuName(exported), "Muse");
  const firstCommit = await repo.publish("Muse 1.0.0", copyPackage(exported));

  await installSettings(view, first);
  await checkRepository(view);
  const details = await previewDetails(view);
  assert.equal(details.출처, `Git · ${repository}`);
  assert.equal(details.버전, `1.0.0 · 커밋 ${firstCommit}`);
  assert.equal(details.헤더, "Muse (메뉴)");
  await install(view);
  await ui.shows("Muse을 설치했어요.");
  const [copy] = await installed(app);
  assert.equal(copy.origin, `git:${repository}`);
  assert.deepEqual(copy.bundle, muse("Muse"));
  assert.equal(await menuName(installedCopy), "Muse");
  await h.headerMenu("Muse");
  await view.find(() => h.tabs().includes("Muse"), "Muse tab");
  assert.match(frameIn(h.activeBody()).getAttribute("srcdoc"), /<li>First idea<\/li>/);

  const [original] = (await library(app, { op: "list", context: scope })).filter(
    (item) => item.origin === null,
  );
  await plan(app, {
    "메뉴 이름을 Muse board로 바꿔 줘": [
      { action: "addon_draft", args: { artifactId: original.id, ...muse("Muse board") } },
    ],
  });
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("메뉴 이름을 Muse board로 바꿔 줘");
  const revision = await draft(view, "고쳐요");
  assert.deepEqual(rows(revision)[1], ["헤더", "Muse board (메뉴)"]);
  assert.deepEqual(
    [...revision.querySelectorAll('[aria-label="바뀌는 내용"] li')].map((li) => li.textContent),
    ["헤더 변경"],
  );
  assert.ok(revision.querySelector('iframe[title="Muse 미리보기"]'));
  await save(revision, "원본에 반영했어요");
  const kept = async (message) => {
    assert.equal(await menuName(installedCopy), "Muse", message);
    const now = await library(app, { op: "get", id: copy.id, context: null });
    assert.deepEqual([now.revision, now.bundle.manifest.headers[0].title], [copy.revision, "Muse"]);
  };
  assert.equal(await menuName(exported), "Muse", "the exported copy keeps the old name");
  await kept("the installed copy keeps the old name after the original changed");
  assert.deepEqual(
    (await menuItems(view, h)).filter((name) => name.startsWith("Muse")),
    ["Muse"],
  );

  assert.equal(await exportFrom(revision), exported, "the same exported folder is replaced");
  assert.equal(await menuName(exported), "Muse board");
  await kept("exporting does not touch the installed copy");

  const secondCommit = await repo.publish("Rename the menu", copyPackage(exported));
  await installSettings(view, revision);
  await checkRepository(view);
  const update = await previewDetails(view);
  assert.equal(update.버전, `1.0.0 · 커밋 ${secondCommit}`);
  assert.equal(update.헤더, "Muse board (메뉴)");
  await kept("checking the repository does not update the installed copy");
  await install(view);
  const updated = await installed(app);
  assert.deepEqual(
    updated.map((item) => [item.id, item.revision, item.bundle.manifest.headers[0].title]),
    [[copy.id, copy.revision + 1, "Muse board"]],
    "the same installation was updated",
  );
  assert.equal(await menuName(installedCopy), "Muse board");
  assert.deepEqual(
    await until(async () => {
      const names = (await menuItems(view, h)).filter((name) => name.startsWith("Muse"));
      return names[0] === "Muse board" ? names : null;
    }, "renamed menu item"),
    ["Muse board"],
  );

  await repo.publish("Muse 1.1.0 without its panel", async (folder) => {
    await writeFile(
      join(folder, "artifact.json"),
      JSON.stringify(muse("Muse board", "1.1.0").manifest),
    );
    await rm(join(folder, "panels"), { recursive: true });
  });
  await checkRepository(view);
  const alert = await view.find(
    () =>
      [...view.doc.querySelectorAll('[role="alert"]')].find((el) =>
        el.textContent.includes("panels/muse.json"),
      ),
    "missing entry error",
  );
  assert.match(alert.textContent, /Missing package entry: panels\/muse\.json/);
  assert.ok(!view.doc.querySelector('[aria-label="설치 전 확인"]'), "nothing to install");
  assert.deepEqual(await installed(app), updated, "the installed copy is unchanged");
  assert.deepEqual(await json(join(installedCopy, "panels", "muse.json")), {
    type: "list",
    items: ["First idea", "Second idea"],
  });
  await view.click("Muse 닫기");
  await view.find(() => !h.tabs().includes("Muse"), "tab closed");
  await h.headerMenu("Muse board");
  await view.find(() => h.tabs().includes("Muse"), "Muse tab again");
  assert.match(
    frameIn(h.activeBody()).getAttribute("srcdoc"),
    /<ul><li>First idea<\/li><li>Second idea<\/li><\/ul>/,
  );
  assert.deepEqual(
    problems(app).map(([command]) => command),
    ["preview_artifact_git"],
    "the refused update is the only failed call",
  );
});
