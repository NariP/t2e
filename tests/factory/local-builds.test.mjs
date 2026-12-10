import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { publishDesktop, publishWeb } from "../../scripts/local-builds.mjs";

test("publishes one web output and rolls back a failed build", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "t2e-build-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const build = (text) => async (dir) => {
    await writeFile(join(dir, "index.html"), text);
    await writeFile(join(dir, `${text}.js`), text);
  };
  await publishWeb(root, build("first"));
  await assert.rejects(
    publishWeb(root, async (dir) => {
      await build("partial")(dir);
      throw Error("failed");
    }),
  );
  assert.equal(await readFile(join(root, "dist/index.html"), "utf8"), "first");
  const abandoned = join(root, ".out/local-builds/web/pending-ABC123");
  const active = join(root, ".out/local-builds/web/pending-xyz123");
  for (const [dir, pid] of [
    [abandoned, 2147483647],
    [active, process.pid],
  ]) {
    await mkdir(dir);
    await writeFile(join(dir, "owner-pid"), String(pid));
  }
  await publishWeb(root, build("last"));
  await assert.rejects(readdir(abandoned));
  assert.deepEqual(await readdir(active), ["owner-pid"]);
  assert.deepEqual((await readdir(join(root, "dist"))).sort(), ["index.html", "last.js"]);
});

test("retains the running desktop, retries cleanup, and leaves unrelated paths untouched", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "t2e-app-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const built = join(root, "compiled", "t2e.app");
  await mkdir(join(built, "Contents/MacOS"), { recursive: true });
  await writeFile(join(built, "Contents/MacOS/t2e"), "binary", { mode: 0o755 });
  const builds = join(root, ".out/local-builds/desktop");
  const first = await publishDesktop(root, built, () => false);
  await mkdir(join(builds, "unrelated"));
  await symlink(join(root, "compiled"), join(builds, "build-link"));
  const second = await publishDesktop(root, built, (path) => path === first);
  assert.equal(await readFile(join(first, "Contents/MacOS/t2e"), "utf8"), "binary");
  const third = await publishDesktop(root, built, () => false);
  await assert.rejects(readFile(join(first, "Contents/MacOS/t2e")));
  await assert.rejects(readFile(join(second, "Contents/MacOS/t2e")));
  assert.equal(await readFile(join(third, "Contents/MacOS/t2e"), "utf8"), "binary");
  assert.equal(await readFile(join(built, "Contents/MacOS/t2e"), "utf8"), "binary");
  assert.deepEqual(
    (await readdir(builds)).filter((n) => ["unrelated", "build-link"].includes(n)).sort(),
    ["build-link", "unrelated"],
  );
});
