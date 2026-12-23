import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildTauriFeed } from "../../scripts/create-tauri-update.mjs";
import { openApp } from "./app.mjs";
import { settledRender } from "./conversation-helpers.mjs";
import { buildFixtureBinary, cleanup, host } from "./fixture-host.mjs";

const app = "UpdateFixture.app";
const archive = `${app}.tar.gz`;

test("the macOS release bundles the app and DMG with updater artifacts", async () => {
  const pkg = JSON.parse(await readFile("package.json", "utf8"));
  const config = "src-tauri/tauri.release.conf.json";
  assert.equal(
    pkg.scripts["package:release"],
    `node scripts/toolchain.mjs tauri build --config ${config}`,
  );
  const { bundle } = JSON.parse(await readFile(config, "utf8"));
  assert.deepEqual(bundle.targets, ["app", "dmg"]);
  assert.equal(bundle.createUpdaterArtifacts, true);
});

async function bundle(dir, destination, version) {
  const contents = join(destination, app, "Contents");
  const bin = join(contents, "MacOS");
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(contents, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>invalid.test.t2e-update</string><key>CFBundleExecutable</key><string>UpdateFixture</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>${version}</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`,
  );
  const source = join(dir, `fixture-${version}.c`);
  await writeFile(source, `#include <stdio.h>\nint main(void){puts("${version}");return 0;}\n`);
  execFileSync("/usr/bin/clang", [source, "-o", join(bin, "UpdateFixture")], { stdio: "pipe" });
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", join(destination, app)], {
    stdio: "pipe",
  });
}

async function releaseFeed(t) {
  const dir = await mkdtemp(join(tmpdir(), "t2e-update-"));
  cleanup(t, () => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "profile");
  await mkdir(root);
  await writeFile(join(root, "update-fixture"), "synthetic");
  await bundle(dir, join(root, "installed"), "0.1.0");
  await bundle(dir, join(dir, "payload"), "0.2.0");
  const artifact = join(root, archive);
  execFileSync("/usr/bin/tar", ["-czf", artifact, "-C", join(dir, "payload"), app], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  const signature = createHash("sha256")
    .update(await readFile(artifact))
    .digest("hex");
  const target = process.arch === "arm64" ? "darwin-aarch64" : "darwin-x86_64";
  await buildTauriFeed({
    version: "0.2.0",
    platforms: {
      [target]: { url: `https://updates.example.invalid/${archive}`, signature },
    },
    destination: join(root, "feed"),
  });
  return root;
}

function installedVersion(root) {
  return execFileSync(join(root, "installed", app, "Contents/MacOS/UpdateFixture"), {
    encoding: "utf8",
  }).trim();
}

test(
  "a changed offer or tampered archive leaves the installed app untouched",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const root = await releaseFeed(t);
    await writeFile(join(root, "fixture-marker"), "synthetic");
    const backend = host(buildFixtureBinary("maintenance-fixture"), root);
    cleanup(t, () => backend.close());
    assert.equal(await backend.invoke("release_status"), "0.2.0");
    await assert.rejects(
      backend.invoke("release_install", { version: "0.3.0" }),
      /version changed/,
    );
    await writeFile(join(root, archive), "tampered");
    await assert.rejects(
      backend.invoke("release_install", { version: "0.2.0" }),
      /digest mismatch/,
    );
    assert.equal(installedVersion(root), "0.1.0");
    await assert.rejects(readFile(join(root, "apply-receipt")), { code: "ENOENT" });
  },
);

const label = "v0.2.0으로 업데이트";
const updateButtons = (view) =>
  [...view.doc.querySelectorAll("button")].filter((node) => node.textContent.trim() === label);

test(
  "a published v0.2.0 shows one update button that keeps the app usable, applies the archive on one click and disappears after reopening on v0.2.0",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const root = await releaseFeed(t);
    const opened = await openApp(t, { root, language: "ko" });
    let view = opened.view;
    await view.button(label);
    assert.equal(updateButtons(view).length, 1);
    await view.click("프로젝트");
    await view.click("봇");
    await view.click("오늘");
    await view.find(
      () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]:not(:disabled)'),
      "composer still usable",
    );
    assert.equal(updateButtons(view).length, 1);
    await assert.rejects(readFile(join(root, "apply-receipt")), { code: "ENOENT" });
    await view.click(label);
    await view.find(() => updateButtons(view).length === 0, "update applied");
    assert.equal((await readFile(join(root, "apply-receipt"), "utf8")).trim(), "0.2.0");
    assert.equal(
      opened.backend.calls.filter((call) => call.command === "release_install").length,
      1,
    );
    assert.equal(installedVersion(root), "0.2.0");
    view = await opened.restart();
    await view.find(() => view.doc.querySelector("textarea"), "reopened app");
    await view.find(
      () => opened.backend.calls.some((call) => call.command === "release_status"),
      "release check",
    );
    assert.equal(await opened.backend.invoke("release_status"), null);
    await settledRender(view);
    assert.equal(updateButtons(view).length, 0);
  },
);
