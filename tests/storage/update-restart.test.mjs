import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildFeed } from "../../scripts/create-update.mjs";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { buildFixtureBinary, host } from "../desktop/fixture-host.mjs";

test(
  "signed feed stages a real macOS PKG on one click and the isolated installed app reports the new version on restart",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "t2e-update-"));
    let backend;
    let ui;
    t.after(async () => {
      try {
        ui?.close();
      } finally {
        await backend?.close();
        await rm(dir, { recursive: true, force: true });
      }
    });
    const root = join(dir, "profile");
    await mkdir(root);
    await writeFile(join(root, "fixture-marker"), "synthetic");
    await writeFile(join(root, "update-fixture"), "synthetic");
    const app = "UpdateFixture.app";
    const create = async (dest, v) => {
      const contents = join(dest, app, "Contents");
      const bin = join(contents, "MacOS");
      await mkdir(bin, { recursive: true });
      await writeFile(
        join(contents, "Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>invalid.test.t2e-update</string><key>CFBundleExecutable</key><string>UpdateFixture</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>${v}</string><key>CFBundleShortVersionString</key><string>${v}</string></dict></plist>`,
      );
      const source = join(dir, `fixture-${v}.c`);
      await writeFile(source, `#include <stdio.h>\nint main(void){puts("${v}");return 0;}\n`);
      execFileSync("/usr/bin/clang", [source, "-o", join(bin, "UpdateFixture")], { stdio: "pipe" });
      execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", join(dest, app)], {
        stdio: "pipe",
      });
    };
    await create(join(root, "installed"), "0.1.0");
    const payload = join(dir, "payload");
    await create(payload, "0.2.0");
    const pkg = join(root, "t2e.pkg");
    execFileSync(
      "/usr/bin/pkgbuild",
      [
        "--root",
        payload,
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
    await writeFile(
      join(root, "test-public.pem"),
      publicKey.export({ type: "spki", format: "pem" }),
    );
    await buildFeed({
      pkg,
      url: "https://updates.example.invalid/t2e.pkg",
      version: "0.2.0",
      destination: join(root, "feed"),
      privateKey,
    });
    const binary = buildFixtureBinary("maintenance-fixture");
    backend = host(binary, root);
    const code = await buildDesktop();
    ui = mountDesktop(code, { invoke: (c, a) => backend.invoke(c, a) });
    await ui.button("Update to v0.2.0");
    await ui.click("Storage");
    await assert.rejects(readFile(join(root, "apply-receipt")), { code: "ENOENT" });
    await ui.click("Update to v0.2.0");
    await ui.find(
      () => !ui.doc.body.textContent.includes("Update to v0.2.0"),
      "one-click installer",
    );
    const data = await readFile(join(root, "apply-receipt"), "utf8");
    assert.equal(data.trim(), "0.2.0");
    assert.equal(
      execFileSync(join(root, "installed", app, "Contents/MacOS/UpdateFixture"), {
        encoding: "utf8",
      }).trim(),
      "0.2.0",
    );
    ui.close();
    await backend.close();
    backend = host(binary, root);
    ui = mountDesktop(code, { invoke: (c, a) => backend.invoke(c, a) });
    await ui.button("Codex");
    assert.equal(await backend.invoke("release_status"), null);
    assert.ok(!ui.doc.body.textContent.includes("Update to v0.2.0"));
  },
);
