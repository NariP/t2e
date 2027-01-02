import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { buildExtension } from "../../integrations/chrome-extension/build.mjs";
import { generateAttribution } from "../../scripts/attribution.mjs";
import { auditDistribution, auditNativePaths } from "../../scripts/audit-distribution.mjs";
test("distribution audit checks each archive and refuses a missing app notice", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "license-candidate-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source.tar.gz");
  const resources = join(root, "test.app", "Contents", "Resources");
  await mkdir(join(resources, "chrome"), { recursive: true });
  execFileSync("tar", [
    "-czf",
    source,
    "LICENSE",
    "NOTICE",
    "TRADEMARK.md",
    "vendor",
    "pnpm-lock.yaml",
    "src-tauri/Cargo.lock",
  ]);
  for (const file of ["LICENSE", "NOTICE", "TRADEMARK.md"])
    await copyFile(resolve(file), join(resources, file));
  const zip = await buildExtension(join(root, "extension"));
  await copyFile(zip.archive, join(resources, "chrome", "t2e-chrome-extension.zip"));
  const metadata = join(resources, "kit");
  await mkdir(metadata, { recursive: true });
  for (const file of ["LICENSE", "NOTICE"])
    await copyFile(resolve("vendor", "agent-kit", file), join(metadata, file));
  for (const name of ["agent-kit", "agent-kit-ui", "agent-kit-task-queue"])
    await copyFile(resolve("vendor", name, "manifest.json"), join(metadata, `${name}.json`));
  const mobile = resolve("vendor/agent-kit-mobile");
  const simulator = join(resources, "simulator");
  await mkdir(simulator);
  for (const file of ["manifest.json", "LICENSE", "NOTICE"])
    await copyFile(join(mobile, file), join(simulator, file));
  for (const file of ["LICENSE", "NOTICE", "LICENSE-APACHE-2.0"])
    await copyFile(
      join(mobile, "packages/mobile-ios/third-party", file),
      join(simulator, `ios-${file}`),
    );
  const main = join(root, "test.app", "Contents", "MacOS", "t2e");
  await mkdir(join(root, "test.app", "Contents", "MacOS"), { recursive: true });
  const header = Buffer.from("cffaedfe", "hex");
  await writeFile(
    main,
    Buffer.concat([header, Buffer.from(join(process.cwd(), "src", "main.rs"))]),
  );
  await assert.rejects(
    auditDistribution(source, join(root, "test.app")),
    /private build path.*Contents\/MacOS\/t2e/iu,
  );
  await writeFile(main, header);
  await generateAttribution(join(resources, "attribution"));
  await auditDistribution(source, join(root, "test.app"));
  await writeFile(join(metadata, "agent-kit-ui.json"), "{}");
  await assert.rejects(auditDistribution(source, join(root, "test.app")), /agent-kit-ui/);
  await copyFile(resolve("vendor/agent-kit-ui/manifest.json"), join(metadata, "agent-kit-ui.json"));
  await writeFile(join(resources, "NOTICE"), "foreign attribution");
  await assert.rejects(auditDistribution(source, join(root, "test.app")), /NOTICE/);
});

test("packaged Mach-O code excludes private build folders from this or another machine", async (t) => {
  const app = await mkdtemp(join(tmpdir(), "synthetic-release-"));
  t.after(() => rm(app, { recursive: true, force: true }));
  const main = join(app, "Contents", "MacOS", "t2e");
  const helper = join(app, "Contents", "Resources", "simulator", "capture");
  await mkdir(join(app, "Contents", "MacOS"), { recursive: true });
  await mkdir(join(app, "Contents", "Resources", "simulator"), { recursive: true });
  const mach = (text) => Buffer.concat([Buffer.from("cffaedfe", "hex"), Buffer.from(text)]);
  const clean = mach(
    [
      "~/Library/Application Support",
      "/System/Library/Frameworks",
      "/Users/Shared/",
      "/Users/",
      "/home/",
      "/tmp/",
      "/t2e/source/src/main.rs",
    ].join("\0"),
  );
  await writeFile(main, clean);
  await writeFile(helper, clean);
  assert.equal(await auditNativePaths(app), 2);
  const cache = process.env.CARGO_HOME;
  process.env.CARGO_HOME = "/opt/test-native-audit-cache";
  t.after(() => {
    if (cache === undefined) Reflect.deleteProperty(process.env, "CARGO_HOME");
    else process.env.CARGO_HOME = cache;
  });
  for (const [file, relative, value, kind] of [
    [main, "Contents/MacOS/t2e", join(process.cwd(), "src", "main.rs"), "checkout"],
    [
      helper,
      "Contents/Resources/simulator/capture",
      join(process.env.CARGO_HOME, "registry", "src", "lib.rs"),
      "cache",
    ],
    [
      helper,
      "Contents/Resources/simulator/capture",
      ["", "Users", "fixture-builder", "Build", "src", "lib.rs"].join("/"),
      "home",
    ],
    [
      main,
      "Contents/MacOS/t2e",
      [
        "",
        "private",
        "var",
        "folders",
        "aa",
        "b".repeat(25),
        "T",
        "release-checkout",
        "src",
        "lib.rs",
      ].join("/"),
      "temporary",
    ],
  ]) {
    await writeFile(file, mach(value));
    await assert.rejects(auditNativePaths(app), (cause) => {
      assert.ok(cause.message.includes(relative));
      assert.ok(cause.message.includes(kind));
      assert.equal(cause.message.includes(value), false);
      return true;
    });
    await writeFile(file, clean);
  }
});

test("a shared folder path in the app's code ends with a slash, so text the linker places after it cannot look like a private home path", async () => {
  const open = [];
  for (const file of await readdir("src-tauri/src", { recursive: true })) {
    if (!file.endsWith(".rs")) continue;
    const code = await readFile(join("src-tauri/src", file), "utf8");
    if (code.includes('"/Users/Shared"')) open.push(file);
  }
  assert.deepEqual(open, []);
});
