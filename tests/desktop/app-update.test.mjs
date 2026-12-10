import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildFeed } from "../../scripts/create-update.mjs";
import { openApp } from "./app.mjs";
import { cleanup } from "./fixture-host.mjs";

const app = "UpdateFixture.app";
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
  const pkg = join(root, "t2e.pkg");
  execFileSync(
    "/usr/bin/pkgbuild",
    [
      "--root",
      join(dir, "payload"),
      "--identifier",
      "invalid.test.t2e-update",
      "--version",
      "0.2.0",
      "--install-location",
      "/Applications",
      pkg,
    ],
    { stdio: "pipe" },
  );
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await writeFile(join(root, "test-public.pem"), publicKey.export({ type: "spki", format: "pem" }));
  await buildFeed({
    pkg,
    url: "https://updates.example.invalid/t2e.pkg",
    version: "0.2.0",
    destination: join(root, "feed"),
    privateKey,
  });
  return root;
}

const label = "v0.2.0으로 업데이트";
const updateButtons = (view) =>
  [...view.doc.querySelectorAll("button")].filter((node) => node.textContent.trim() === label);

test(
  "a published v0.2.0 shows one update button that keeps the app usable, starts the installer on one click and disappears after reopening on v0.2.0",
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
    await view.find(() => view.doc.querySelector("textarea"), "composer still usable");
    assert.equal(updateButtons(view).length, 1);
    await assert.rejects(readFile(join(root, "apply-receipt")), { code: "ENOENT" });
    await view.click(label);
    await view.find(() => updateButtons(view).length === 0, "installer started");
    assert.equal((await readFile(join(root, "apply-receipt"), "utf8")).trim(), "0.2.0");
    assert.equal(
      opened.backend.calls.filter((call) => call.command === "release_install").length,
      1,
    );
    assert.equal(
      execFileSync(join(root, "installed", app, "Contents/MacOS/UpdateFixture"), {
        encoding: "utf8",
      }).trim(),
      "0.2.0",
    );
    view = await opened.restart();
    await view.find(() => view.doc.querySelector("textarea"), "reopened app");
    await view.find(
      () => opened.backend.calls.some((call) => call.command === "release_status"),
      "release check",
    );
    assert.equal(await opened.backend.invoke("release_status"), null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(updateButtons(view).length, 0);
  },
);
