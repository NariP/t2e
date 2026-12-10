import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";

const repo = fileURLToPath(new URL("../", import.meta.url));
export function parseOptions(argv, identity) {
  const keys = [
    "chromium",
    "legacy-extension",
    "t2e-extension",
    "legacy-id",
    "t2e-id",
    "legacy-host",
    "t2e-host",
  ];
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: Object.fromEntries(keys.map((k) => [k, { type: "string" }])),
  });
  for (const k of keys) assert.ok(values[k], `Missing --${k}`);
  for (const k of ["chromium", "legacy-extension", "t2e-extension"])
    assert.ok(isAbsolute(values[k]), `Use an absolute path for --${k}`);
  for (const key of ["legacy", "t2e"]) {
    assert.match(values[`${key}-id`], /^[a-p]{32}$/);
    assert.match(values[`${key}-host`], /^[a-z0-9_]+(?:\.[a-z0-9_]+)+$/);
  }
  assert.equal(values["t2e-host"], identity.host);
  assert.equal(values["t2e-id"], identity.extensionId);
  assert.notEqual(values["legacy-host"], identity.host);
  assert.notEqual(values["legacy-id"], identity.extensionId);
  return {
    binary: values.chromium,
    t2ePath: values["t2e-extension"],
    legacyPath: values["legacy-extension"],
    legacyId: values["legacy-id"],
    legacyHost: values["legacy-host"],
    t2eId: identity.extensionId,
    t2eHost: identity.host,
  };
}
export async function extensionIdentity(path, expected) {
  const folder = await realpath(path);
  if (folder.includes(",")) throw Error("Extension directory names must not contain a comma.");
  const manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(typeof manifest.key === "string");
  const digest = createHash("sha256")
    .update(Buffer.from(manifest.key, "base64"))
    .digest("hex")
    .slice(0, 32);
  const id = Array.from(digest, (k) => String.fromCharCode(97 + Number.parseInt(k, 16))).join("");
  assert.equal(id, expected, "Extension ID does not match its manifest key");
  const worker = await realpath(resolve(folder, manifest.background.service_worker));
  assert.ok(
    worker.startsWith(folder + sep) && (await stat(worker)).isFile(),
    "Missing local service worker",
  );
  return { id, folder };
}
export function verifyCounters(before, after, origin) {
  assert.deepEqual(before, { t2e: 1, legacy: 0, origin, status: "paired" });
  assert.deepEqual(after, { t2e: 1, legacy: 0, origin: null, status: "disconnected" });
}
export async function fixturePairing(service) {
  const reader = createInterface({ input: service.stdout });
  let diagnostic = "";
  let timer;
  service.stderr.setEncoding("utf8").on("data", (part) => {
    diagnostic = (diagnostic + part).slice(-1024);
  });
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(
        () => reject(Error(`Native listener timed out. ${diagnostic.trim()}`)),
        6000,
      );
      service.once("error", reject);
      service.once("close", (code, signal) => {
        reject(
          Error(`Native listener stopped (${signal || `exit ${code}`}). ${diagnostic.trim()}`),
        );
      });
      reader.once("line", (line) => {
        if (/^[a-f0-9]{16}$/.test(line)) resolve(line);
        else reject(Error("Native listener returned an invalid pairing code."));
      });
    });
  } finally {
    clearTimeout(timer);
    reader.close();
  }
}
function helper() {
  const env = {
    ...process.env,
    PATH: [process.env.PATH, join(homedir(), ".cargo/bin")].join(delimiter),
  };
  const r = spawnSync(
    "cargo",
    [
      "build",
      "--locked",
      "--offline",
      "--manifest-path",
      join(repo, "integrations/chrome-host/Cargo.toml"),
      "--example",
      "coexistence-host",
      "--message-format",
      "json",
    ],
    { cwd: repo, env, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" },
  );
  if (r.error) throw r.error;
  if (r.status !== 0) throw Error(r.stderr || "Native fixture build failed");
  return (
    r.stdout
      .trim()
      .split("\n")
      .map(JSON.parse)
      .find((x) => x.target?.name === "coexistence-host" && x.executable)?.executable ??
    assert.fail("No native fixture binary")
  );
}
async function run(argv) {
  const identity = JSON.parse(
    await readFile(join(repo, "integrations/chrome-extension/identity.json"), "utf8"),
  );
  const op = parseOptions(argv, identity);
  if (process.platform !== "darwin") throw Error("This acceptance test needs a macOS host.");
  const [first, second] = await Promise.all([
    extensionIdentity(op.t2ePath, op.t2eId),
    extensionIdentity(op.legacyPath, op.legacyId),
  ]);
  assert.notEqual(first.folder, second.folder);
  await access(op.binary);
  const tmp = await mkdtemp(join(tmpdir(), "t2e-coexist-"));
  let browser;
  let server;
  let service;
  const bin = join(tmp, "t2e-host");
  const status = (arg) => {
    const r = spawnSync(bin, [arg], { encoding: "utf8" });
    if (r.status !== 0) throw Error(r.stderr || "Fixture operation failed");
    return r.stdout.trim();
  };
  try {
    const profile = join(tmp, "profile");
    const registries = [
      join(profile, "NativeMessagingHosts"),
      ...["Google/Chrome", "Google/Chrome for Testing", "Chromium"].map((flavor) =>
        join(tmp, "Library", "Application Support", flavor, "NativeMessagingHosts"),
      ),
    ];
    await Promise.all(registries.map((registry) => mkdir(registry, { recursive: true })));
    await writeFile(join(tmp, "coexistence.json"), JSON.stringify({ legacyId: op.legacyId }), {
      mode: 0o600,
    });
    const exe = helper();
    for (const [name, id, file] of [
      [op.t2eHost, op.t2eId, bin],
      [op.legacyHost, op.legacyId, join(tmp, "legacy-host")],
    ]) {
      await copyFile(exe, file);
      await chmod(file, 0o700);
      await Promise.all(
        registries.map((registry) =>
          writeFile(
            join(registry, `${name}.json`),
            JSON.stringify({
              name,
              type: "stdio",
              description: "Isolated acceptance host",
              path: file,
              allowed_origins: [`chrome-extension://${id}/`],
            }),
            { mode: 0o600 },
          ),
        ),
      );
    }
    console.log("Starting Chromium with a fresh profile and both extensions");
    browser = await chromium.launchPersistentContext(profile, {
      headless: true,
      chromiumSandbox: true,
      ignoreDefaultArgs: ["--disable-extensions"],
      executablePath: op.binary,
      timeout: 18000,
      env: { HOME: tmp, TMPDIR: tmp, PATH: process.env.PATH, LANG: "en_US.UTF-8" },
      args: [
        `--load-extension=${first.folder},${second.folder}`,
        `--disable-extensions-except=${first.folder},${second.folder}`,
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--proxy-server=http://127.0.0.1:9",
        "--proxy-bypass-list=127.0.0.1;localhost",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
      ],
    });
    const worker = async (id) => {
      const match = (w) => new URL(w.url()).hostname === id;
      return (
        browser.serviceWorkers().find(match) ??
        browser.waitForEvent("serviceworker", { predicate: match, timeout: 12000 })
      );
    };
    const [active, legacy] = await Promise.all([worker(first.id), worker(second.id)]);
    console.log("Both extension service workers registered");
    const baseline = () =>
      legacy.evaluate(
        async (host) => chrome.runtime.sendNativeMessage(host, { action: "coexistenceStatus" }),
        op.legacyHost,
      );
    assert.equal((await baseline()).state, "synthetic-legacy-baseline");
    service = spawn(bin, ["--serve"], { stdio: ["pipe", "pipe", "pipe"] });
    const pairingCode = await fixturePairing(service);
    const popup = await browser.newPage();
    await popup.goto(`chrome-extension://${first.id}/popup.html`);
    await popup.getByLabel("Code from T2E").fill(pairingCode);
    await popup.getByRole("button", { name: "Pair profile" }).click();
    await popup
      .locator("#status")
      .filter({ hasText: /^paired$/ })
      .waitFor({ timeout: 6000 });
    server = createServer((_, res) => res.end("<title>Local acceptance page</title>"));
    await new Promise((ok, fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", ok);
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const page = await browser.newPage();
    await page.goto(origin);
    await page.bringToFront();
    const share = await popup.evaluate(async (selectedUrl) => {
      const { createProfileClient } = await import(chrome.runtime.getURL("client.mjs"));
      const profile = createProfileClient({
        read: () => chrome.storage.local.get(["token", "paused"]),
        write: (value) => chrome.storage.local.set(value),
        send: (host, body) => chrome.runtime.sendNativeMessage(host, body),
      });
      return profile.shareTab(selectedUrl);
    }, page.url());
    assert.equal(share.origin, origin);
    const deadline = Date.now() + 6000;
    while (JSON.parse(status("--status")).t2e !== 1 && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 80));
    const pre = JSON.parse(status("--status"));
    assert.equal(pre.t2e, 1);
    assert.equal(pre.legacy, 0);
    assert.equal(pre.origin, origin);
    assert.equal(pre.status, "paired");
    status("--revoke");
    const refused = await active.evaluate(
      async ({ host, origin }) => {
        const { token } = await chrome.storage.local.get("token");
        return chrome.runtime.sendNativeMessage(host, {
          protocol: 1,
          action: "shareTab",
          token,
          origin,
        });
      },
      { host: op.t2eHost, origin },
    );
    assert.equal(refused.ok, false);
    assert.equal((await baseline()).state, "synthetic-legacy-baseline");
    const result = JSON.parse(status("--status"));
    verifyCounters(pre, result, origin);
    console.log(
      "PASS · T2E received one site, legacy received zero, revoke prevented another delivery",
    );
  } finally {
    try {
      await browser?.close();
    } finally {
      service?.stdin.end();
      service?.kill("SIGTERM");
      if (server) await new Promise((r) => server.close(r));
      await rm(tmp, { recursive: true, force: true });
    }
  }
}
if (import.meta.main)
  run(process.argv.slice(2)).catch((e) => {
    console.error(String(e.message));
    process.exitCode = 1;
  });
