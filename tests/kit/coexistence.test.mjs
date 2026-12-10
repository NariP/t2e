import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  extensionIdentity,
  fixturePairing,
  parseOptions,
  verifyCounters,
} from "../../scripts/verify-chrome-coexistence.mjs";

test("coexistence native listener reports the operating system error and exit status before pairing", async () => {
  const child = spawn(process.execPath, [
    "-e",
    "process.stderr.write('operation denied'); process.exitCode = 9",
  ]);
  await assert.rejects(fixturePairing(child), /exit 9.*operation denied/);
  const paired = spawn(process.execPath, ["-e", "console.log('0011223344556677')"]);
  assert.equal(await fixturePairing(paired), "0011223344556677");
});

test("coexistence harness checks actual extension keys, distinct host bindings and received action counts", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "coexist-options-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const t2e = JSON.parse(await readFile("integrations/chrome-extension/identity.json", "utf8"));
  const legacy = join(folder, "legacy");
  await mkdir(legacy);
  const { publicKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" });
  const id = Array.from(createHash("sha256").update(der).digest("hex").slice(0, 32), (v) =>
    String.fromCharCode(97 + Number.parseInt(v, 16)),
  ).join("");
  await writeFile(
    join(legacy, "manifest.json"),
    JSON.stringify({
      manifest_version: 3,
      key: der.toString("base64"),
      background: { service_worker: "entry.js" },
    }),
  );
  await writeFile(join(legacy, "entry.js"), "");
  assert.equal((await extensionIdentity(legacy, id)).id, id);
  await assert.rejects(extensionIdentity(legacy, t2e.extensionId), /ID/);
  const args = [
    "--chromium",
    process.execPath,
    "--t2e-extension",
    resolve(".out/chrome-extension"),
    "--legacy-extension",
    legacy,
    "--t2e-id",
    t2e.extensionId,
    "--legacy-id",
    id,
    "--t2e-host",
    t2e.host,
    "--legacy-host",
    "example.legacy",
  ];
  assert.equal(parseOptions(args, t2e).legacyHost, "example.legacy");
  assert.throws(() => parseOptions([...args, "--no-sandbox"], t2e));
  assert.throws(() => parseOptions([...args.slice(0, -1), t2e.host], t2e));
  assert.throws(() => parseOptions([...args.slice(0, -1), "../legacy"], t2e));
  const origin = "http://127.0.0.1:1234";
  const before = { t2e: 1, legacy: 0, origin, status: "paired" };
  const after = { t2e: 1, legacy: 0, origin: null, status: "disconnected" };
  verifyCounters(before, after, origin);
  assert.throws(() => verifyCounters(before, { ...after, t2e: 2 }, origin));
  assert.throws(() => verifyCounters({ ...before, legacy: 1 }, after, origin));
  assert.throws(() => verifyCounters(before, { ...after, status: "paired" }, origin));
});
