import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildFeed } from "../../scripts/create-update.mjs";
test("release job creates a signed static feed without sending an update", async (t) => {
  const work = await mkdtemp(join(tmpdir(), "update-feed-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const fixture = join(work, "test.pkg");
  await writeFile(fixture, "synthetic candidate");
  const dst = join(work, "candidate");
  await buildFeed({
    pkg: fixture,
    url: "https://example.test/app.pkg",
    version: "0.2.0",
    destination: dst,
    privateKey,
  });
  const data = await readFile(join(dst, "release.json"));
  const sig = await readFile(join(dst, "release.json.sig"));
  const sha = createHash("sha256").update("synthetic candidate").digest("hex");
  assert.deepEqual(JSON.parse(data), {
    product: "t2e",
    version: "0.2.0",
    url: "https://example.test/app.pkg",
    sha256: sha,
  });
  assert.ok(verify("sha256", data, publicKey, sig));
  await assert.rejects(
    buildFeed({
      pkg: fixture,
      url: "file:///tmp/payload",
      version: "0.2.0",
      destination: dst,
      privateKey,
    }),
  );
  await assert.rejects(
    buildFeed({
      pkg: fixture,
      url: "https://example.test/app.pkg",
      version: "0.2.1",
      destination: dst,
      privateKey,
    }),
  );
});
