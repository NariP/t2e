import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildTauriFeed } from "../../scripts/create-tauri-update.mjs";

const url = "https://updates.example.invalid/t2e.app.tar.gz";
const arm = { url, signature: " arm-signature\n" };
const pubDate = "2026-12-12T00:00:00Z";
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "t2e-feed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const destination = join(root, "feed");
  const options = { version: "0.2.0", platforms: { "darwin-aarch64": arm }, destination };
  return {
    root,
    destination,
    options,
    read: async () => JSON.parse(await readFile(join(destination, "latest.json"), "utf8")),
  };
}

test("one platform uses the trimmed signature and a default ISO publication date", async (t) => {
  const { options, read } = await fixture(t);
  await buildTauriFeed(options);
  const manifest = await read();
  assert.equal(new Date(manifest.pub_date).toISOString(), manifest.pub_date);
  assert.equal(manifest.version, "0.2.0");
  assert.deepEqual(manifest.platforms, { "darwin-aarch64": { url, signature: "arm-signature" } });
});

test("a static feed combines inline and file signatures without publishing the path", async (t) => {
  const { root, options, read } = await fixture(t);
  const signature = join(root, "intel.app.tar.gz.sig");
  await writeFile(signature, "intel-signature\n");
  const intel = url.replace("t2e", "intel");
  const platforms = { ...options.platforms, "darwin-x86_64": { url: intel, signature } };
  const version = "0.2.0-rc.1+build.42";
  await buildTauriFeed({ ...options, version, notes: "변경 사항", pubDate, platforms });
  assert.deepEqual(await read(), {
    version,
    notes: "변경 사항",
    pub_date: pubDate,
    platforms: {
      "darwin-aarch64": { url, signature: "arm-signature" },
      "darwin-x86_64": { url: intel, signature: "intel-signature" },
    },
  });
});

test("invalid versions, dates, addresses and signatures leave no published or staged files", async (t) => {
  const { root, options } = await fixture(t);
  const empty = join(root, "empty.sig");
  await writeFile(empty, " \n");
  for (const version of ["1.2", "v1.2.3", "01.0.1", "1.2.3-01", "1.2.3-a..z", "1.2.3+"]) {
    await assert.rejects(buildTauriFeed({ ...options, version }), /semver/i);
  }
  for (const date of ["yesterday", "2026-02-31T00:00:00Z", "2026-02-11", ""]) {
    await assert.rejects(buildTauriFeed({ ...options, pubDate: date }), /timestamp/i);
  }
  for (const url of [
    "http://example.invalid/a",
    "file:///a",
    "https://abc:def@example.invalid/a",
    "https://example.invalid/a#part",
  ]) {
    await assert.rejects(
      buildTauriFeed({ ...options, platforms: { arm: { ...arm, url } } }),
      /HTTPS/,
    );
  }
  for (const signature of ["", " \t", empty, null, join(root, "missing.sig")]) {
    await assert.rejects(buildTauriFeed({ ...options, platforms: { arm: { url, signature } } }));
  }
  for (const platforms of [{}, [], null])
    await assert.rejects(buildTauriFeed({ ...options, platforms }));
  assert.deepEqual(await readdir(root), ["empty.sig"]);
});

test("even an empty existing destination is never replaced", async (t) => {
  const { root, destination, options } = await fixture(t);
  await mkdir(destination);
  await assert.rejects(buildTauriFeed(options));
  assert.deepEqual(await readdir(destination), []);
  await writeFile(join(destination, "latest.json"), "original");
  await assert.rejects(buildTauriFeed(options));
  assert.equal(await readFile(join(destination, "latest.json"), "utf8"), "original");
  assert.deepEqual(await readdir(root), ["feed"]);
});
