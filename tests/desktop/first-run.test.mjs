import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openApp } from "./app.mjs";
import { cleanup } from "./fixture-host.mjs";

const installedEngines = () => ({
  nodeFound: true,
  claude: { installed: true, subscription: false },
  codex: { installed: true, subscription: false },
  gemini: { installed: true, subscription: false },
});

async function existingMac(t) {
  const home = await mkdtemp(join(tmpdir(), "t2e-home-"));
  cleanup(t, () => rm(home, { recursive: true, force: true }));
  const legacy = join(home, "Library/Application Support/legacy-agent.example");
  await mkdir(legacy, { recursive: true });
  const db = new DatabaseSync(join(legacy, "workspace.sqlite"));
  db.exec("CREATE TABLE workspace_entities(kind TEXT,id TEXT,body TEXT,PRIMARY KEY(kind,id))");
  db.prepare("INSERT INTO workspace_entities VALUES(?,?,?)").run(
    "project",
    "legacy-p1",
    JSON.stringify({ id: "legacy-p1", org: "hobby", name: "Legacy Atlas", path: "/synthetic" }),
  );
  db.close();
  const git = join(home, "Library/Application Support/legacy-git.example");
  await mkdir(git, { recursive: true });
  await writeFile(
    join(git, "profiles.json"),
    JSON.stringify([{ name: "Legacy Author", email: "legacy@example.invalid" }]),
  );
  await writeFile(
    join(home, ".gitconfig"),
    "[user]\n\tname = Legacy Author\n\temail = legacy@example.invalid\n",
  );
  return home;
}

async function filesIn(dir) {
  const rows = [];
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) rows.push(join(entry.parentPath, entry.name));
  return rows;
}

async function send(view, text) {
  const box = await view.find(() => view.doc.querySelector("textarea"), "composer");
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value").set;
  setter.call(box, text);
  box.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  await view.click("요청 보내기");
}

test("first run offers no migration UI or commands and retains only user settings after reopening", async (t) => {
  const home = await existingMac(t);
  const app = await openApp(t, {
    env: { HOME: home },
    commands: { engines_status: installedEngines },
  });
  let view = app.view;
  const guide = await view.find(() => view.doc.querySelector(".connection-guide"), "guide");
  await view.click("Codex");
  await view.click("한국어");
  const stepTitle = () => guide.querySelector(".guide-step-title")?.textContent;
  await view.find(() => stepTitle() === "크롬 연결 (선택)", "optional Chrome step");
  assert.doesNotMatch(guide.textContent, /백업 가져오기|마지막 이관 결과/);
  await view.click("건너뛰기");
  await view.find(() => stepTitle() === "Git 프로필 (선택)", "optional Git step");
  await view.button("나중에 연결");
  assert.doesNotMatch(guide.textContent, /백업 가져오기|마지막 이관 결과/);
  assert.ok(!app.backend.calls.some(({ command }) => command.startsWith("migration_")));
  await view.click("나중에 연결");
  await view.find(() => !view.doc.querySelector(".connection-guide"), "guide finished");
  await send(view, "다크 모드로 바꿔줘");
  await view.find(() => view.doc.body.textContent.includes("이렇게 바꿀까요?"), "confirmation");
  await view.click("적용");
  await view.find(
    async () =>
      (await app.backend.invoke("read_profile_section", { section: "preferences" }))?.theme ===
      "dark",
    "the confirmed preference is saved",
  );
  view = await app.restart();
  await view.find(
    () => view.doc.body.textContent.includes("프로젝트를 연결해 주세요"),
    "empty Today after reopen",
  );
  assert.ok(!view.doc.querySelector(".connection-guide"), "the finished guide stays closed");
  await view.find(() => view.doc.documentElement.classList.contains("dark"), "dark theme kept");
  assert.match(view.doc.body.textContent, /0개 프로젝트/);
  const index = await app.backend.invoke("workspace_query", {
    request: { kind: "rendererIndex" },
    summary: true,
  });
  assert.deepEqual(index.rows?.projects ?? [], []);
  assert.deepEqual(index.rows?.sessions ?? [], []);
  assert.deepEqual(index.rows?.bots ?? [], []);
  const imports = app.backend.calls.filter((call) => /^migration_/.test(call.command));
  assert.deepEqual(
    imports.map((call) => call.command),
    [],
  );
  const preferences = await app.backend.invoke("read_profile_section", { section: "preferences" });
  assert.equal(preferences.theme, "dark");
  const onboarding = await app.backend.invoke("read_profile_section", { section: "onboarding" });
  assert.deepEqual(onboarding, {
    runner: "codex",
    language: "ko",
    guideFinished: true,
    chrome: {},
  });
  const directory = await app.backend.invoke("read_profile_section", { section: "organizations" });
  assert.deepEqual(directory?.accounts ?? [], []);
  assert.deepEqual(directory?.git?.profiles ?? [], []);
  for (const file of await filesIn(app.root)) {
    const text = await readFile(file).then((data) => data.toString("latin1"));
    for (const marker of ["Legacy Atlas", "Legacy Author", "legacy@example.invalid", "legacy-p1"])
      assert.ok(!text.includes(marker), `${marker} leaked into ${file}`);
  }
});
