import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { sampleAddon, ui, writePackage } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { buildFixtureBinary } from "./fixture-host.mjs";

const repository = "https://private.example.invalid/sketchbook.git";

async function communityRepository(root) {
  const folder = join(root, "fixture-private-repository");
  const pkg = sampleAddon({
    manifest: {
      packageId: "7a3e5d19-2c4b-4e8f-a6d0-5b9c1f2e8d47",
      name: "Sketchbook",
      scripts: ["scripts/tidy.json"],
    },
    files: { "scripts/tidy.json": { type: "steps", steps: ["Tidy the sketches"] } },
  });
  await writePackage(folder, pkg.manifest, pkg.files);
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
      { cwd: folder, encoding: "utf8" },
    ).trim();
  git("init", "-q");
  git("add", ".");
  git("commit", "-q", "-m", "Sketchbook 1.0.0");
  const commit = git("rev-parse", "HEAD");
  await writeFile(join(root, "fixture-private-revision"), commit);
  await writeFile(join(root, "fixture-private-permission"), "granted");
  return { folder, commit, git };
}

const previewDetails = (manager) =>
  Object.fromEntries(
    [...manager.querySelectorAll('[aria-label="설치 전 확인"] dl > div')].map((row) => [
      row.querySelector("dt").textContent,
      row.querySelector("dd").textContent,
    ]),
  );

test("an unlisted community add-on installs from its Git address after the user checks source, version and actions, and the recommended list shows only the version an operator reviewed", async (t) => {
  const app = await openApp(t, { language: "ko" });
  const view = app.view;
  const h = ui(view);
  const { folder, commit } = await communityRepository(app.root);
  const manager = await h.openSettingsTab("애드온");
  await view.find(
    () => manager.textContent.includes("아직 등재된 애드온이나 커넥터가 없어요."),
    "empty list",
  );
  await view.field("Git 주소", repository);
  await view.click("저장소 확인");
  await view.find(() => manager.querySelector('[aria-label="설치 전 확인"]'), "preview");
  const details = previewDetails(manager);
  assert.equal(details.출처, `Git · ${repository}`);
  assert.equal(details.버전, `1.0.0 · 커밋 ${commit}`);
  assert.equal(details.동작, "Tidy the sketches");
  assert.equal(details.헤더, "Board (버튼), Notes (메뉴)");
  await view.click("설치");
  await view.find(() => manager.textContent.includes("Sketchbook을 설치했어요."), "installed");
  const installed = await app.backend.invoke("artifact_library", {
    request: { op: "list", context: null },
  });
  assert.deepEqual(
    installed.map((item) => [item.bundle.manifest.name, item.origin]),
    [["Sketchbook", `git:${repository}`]],
  );
  const catalog = join(app.root, "fixture-recommended.json");
  const review = buildFixtureBinary("review-market");
  const inspect = JSON.parse(
    execFileSync(review, ["preview", folder, repository, commit, catalog], { encoding: "utf8" }),
  );
  assert.equal(inspect.bundle.manifest.name, "Sketchbook");
  execFileSync(review, ["approve", folder, repository, commit, catalog, inspect.reviewId], {
    encoding: "utf8",
  });
  await view.click("추천 목록 새로고침");
  await view.click("Sketchbook 확인");
  await view.find(() => manager.querySelector('[aria-label="설치 전 확인"]'), "reviewed preview");
  const listed = previewDetails(manager);
  assert.equal(listed.버전, `1.0.0 · 커밋 ${commit}`);
  assert.equal(listed.출처, `Git · ${repository}`);
  assert.match(
    manager.textContent,
    new RegExp(`Sketchbook · ${repository} · ${commit.slice(0, 12)}`),
  );
});

test("a reviewed registry subpath installs a connector only for the selected organization", async (t) => {
  const app = await openApp(t, {
    language: "ko",
    sections: {
      organizations: {
        organizations: [
          { id: "personal", name: "Personal", color: "#487b69" },
          { id: "work", name: "Work", color: "#487b69" },
        ],
        current: "work",
        accounts: [],
        defaults: [],
        connectorBindings: [],
      },
    },
  });
  const { folder, git } = await communityRepository(app.root);
  const path = "packages/sample";
  const manifest = {
    schemaVersion: 1,
    kind: "connector",
    packageId: "fixture",
    name: "Sample",
    version: "1.0.0",
    baseUrl: "https://example.invalid",
    actions: [{ id: "fetch", title: "Read sample", operation: "read", path: "/sample" }],
  };
  await writePackage(join(folder, path), manifest, {});
  git("add", path);
  git("commit", "-qm", "connector");
  const commit = git("rev-parse", "HEAD");
  await writeFile(
    join(app.root, "fixture-recommended.json"),
    JSON.stringify({
      schemaVersion: 1,
      name: "Test",
      packages: [{ name: manifest.name, packageId: manifest.packageId, repository, commit, path }],
    }),
  );
  const { view } = app;
  const h = ui(view);
  const manager = await h.openSettingsTab("애드온");
  await view.click("Sample 확인");
  const select = await view.find(
    () => manager.querySelector('[role="combobox"][aria-label="설치할 조직"]'),
    "organization",
  );
  assert.equal(select.textContent.trim(), "Work");
  assert.match(previewDetails(manager).동작, /Read sample/);
  h.key(select, "Enter");
  (await view.find(() => h.byText('[role="option"]', "Personal"), "personal option")).click();
  await view.click("설치");
  await view.find(() => manager.textContent.includes("Sample을 설치했어요."), "installed");
  const list = async (organization) =>
    (
      await app.backend.invoke("artifact_library", {
        request: { op: "list", context: { organization } },
      })
    ).map((x) => x.bundle.manifest.packageId);
  assert.deepEqual(await list("personal"), ["fixture"]);
  assert.deepEqual(await list("work"), []);
});
