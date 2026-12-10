import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("AC-23 AC-26 creator previews, tests headless entries and installs only an explicitly exported release", async (t) => {
  const h = await makeWorkspaceHost(t);
  await h.invoke("write_profile_section", {
    section: "organizations",
    value: {
      current: "personal",
      organizations: [{ id: "personal", name: "Personal", color: "#556688" }],
      accounts: [],
      defaults: [],
    },
  });
  const v = mountDesktop(await buildDesktop(), h);
  t.after(v.close);
  const list = () =>
    h.invoke("artifact_library", {
      request: { op: "list", context: { organization: "personal" } },
    });
  const repo = join(h.root, "fixture-private-repository");
  await mkdir(repo);
  const git = (...argv) =>
    execFileSync(
      "/usr/bin/git",
      [
        "-C",
        repo,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "commit.gpgSign=false",
        ...argv,
      ],
      {
        encoding: "utf8",
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      },
    ).trim();
  git("init", "--quiet", "--template=");
  const dir = join(h.root, "studio", ".out", "addons", "sketchbook");
  const manifest = async (root) => JSON.parse(await readFile(join(root, "artifact.json"), "utf8"));
  const publish = async (n) => {
    await cp(dir, repo, { recursive: true });
    git("add", ".");
    git("commit", "-qm", n);
    await writeFile(join(h.root, "fixture-private-revision"), git("rev-parse", "HEAD"));
  };
  const send = async (s) => {
    await v.field("Message", s);
    await v.click("Send");
  };
  const receipt = (s) => v.find(() => v.doc.body.textContent.includes(s), s);
  await v.click("Workspace");
  await v.click("New conversation");
  await v.field("Name", "Addon creator");
  await v.click("Save");
  await send('사이드패널 탭에 목록을 보여주고 헤더 메뉴에서 여는 "Sketchbook" 애드온 만들어줘');
  const preview = await v.find(
    () => v.doc.querySelector('iframe[title="Sketchbook"]'),
    "local list preview",
  );
  assert.match(preview.getAttribute("srcdoc"), /<li>/);
  await v.click("Save in studio");
  await receipt("Saved Sketchbook.");
  await send("artifact export Sketchbook");
  await receipt(dir);
  await publish("first");
  await v.click("Library");
  await v.field("Git repository", "https://private.example.invalid/sketchbook.git");
  await v.click("Preview Git package");
  await receipt("Repository access required");
  await writeFile(join(h.root, "fixture-private-permission"), "allowed");
  await v.click("Preview Git package");
  await v.click("Install package");
  await v.click("Add-on menu");
  const menu = await v.find(
    () => v.doc.querySelector('[aria-label="Add-on menu entries"] button'),
    "registered menu",
  );
  menu.click();
  const dock = await v.find(
    () => v.doc.querySelector('aside[aria-label="Installed add-ons"] iframe'),
    "installed panel",
  );
  assert.equal(dock.getAttribute("srcdoc"), preview.getAttribute("srcdoc"));
  const source = (await list()).find((r) => r.bundle.manifest.name === "Sketchbook" && !r.origin);
  const installed = (await list()).find((r) => r.bundle.manifest.name === "Sketchbook" && r.origin);
  const actual = join(h.root, "addons", installed.folder);
  await v.click("Workspace");
  await v.click("Addon creator");
  await send(`artifact edit ${source.id} | Open Music`);
  await receipt("Header · Open Music");
  assert.equal((await manifest(dir)).headers[0].title, "Sketchbook");
  assert.equal((await manifest(actual)).headers[0].title, "Sketchbook");
  await v.click("Save revision");
  await receipt("Saved revision 2.");
  await send(`artifact export ${source.id}`);
  await v.find(
    () => h.calls.filter((c) => c.args.request?.op === "export").length === 2,
    "second export",
  );
  await receipt(dir);
  assert.equal((await manifest(dir)).headers[0].title, "Open Music");
  assert.equal((await manifest(actual)).headers[0].title, "Sketchbook");
  await publish("second");
  await v.click("Library");
  const installedLabel = `Sketchbook · addon · ${installed.origin} · v1.0.0`;
  await v.click(installedLabel);
  await v.click("Check package update");
  await v.click("Install package");
  await v.click("Add-on menu");
  await v.click("Open Music");
  assert.equal((await manifest(actual)).headers[0].title, "Open Music");
  await rm(join(repo, "views/main.json"));
  git("add", "-u");
  git("commit", "-qm", "broken entry");
  await writeFile(join(h.root, "fixture-private-revision"), git("rev-parse", "HEAD"));
  await v.click(installedLabel);
  await v.click("Check package update");
  await receipt("Missing package entry: views/main.json");
  assert.ok(
    v.doc.querySelector('aside[aria-label="Installed add-ons"] iframe[title="Sketchbook"]'),
  );
  assert.equal((await manifest(actual)).headers[0].title, "Open Music");
  await v.click("Sketchbook · addon · Studio · v1.0.0");
  await v.click("Edit original");
  const broken = structuredClone(source.bundle);
  broken.manifest.panels[0].entry = "views/bad.json";
  await v.field("Package definition", JSON.stringify(broken));
  await v.click("Validate and preview");
  await receipt("Missing package entry: views/bad.json");
  await v.click("Workspace");
  await v.click("Addon creator");
  await send('화면 없이 실행하는 "Audit" 애드온 만들어줘');
  await receipt("scripts/main.json");
  await v.click("Save in studio");
  await receipt("Saved Audit.");
  await send("artifact export Audit");
  const headlessDir = join(h.root, "studio", ".out", "addons", "audit");
  await receipt(headlessDir);
  await cp(headlessDir, join(h.root, "fixture-package"), { recursive: true });
  await v.click("Library");
  await v.click("Open local package");
  await v.click("Install package");
  const headless = (await list()).find((r) => r.origin && r.bundle.manifest.name === "Audit");
  assert.deepEqual(headless.bundle.manifest.panels, []);
  assert.equal(headless.bundle.files["scripts/main.json"].type, "steps");
  assert.equal(v.doc.querySelector('iframe[title="Audit"]'), null);
});
