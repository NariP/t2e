import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readlink, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  CHROME_FOLDER,
  DEFAULT_APP_BINARY,
  DEV_PROFILE_SUBPATH,
  KEYCHAIN_SERVICE,
  buildCleanEnv,
  cleanupTempHome,
  keychainAccountHash,
  parseQaArgs,
  prepareTempHome,
} from "../../scripts/qa-clean.mjs";

test("parseQaArgs supports --keep, --no-ssh, and --app", () => {
  assert.deepEqual(parseQaArgs([]), { keep: false, ssh: true, app: DEFAULT_APP_BINARY });
  assert.deepEqual(parseQaArgs(["--keep", "--no-ssh", "--app", "./bin/t2e"]), {
    keep: true,
    ssh: false,
    app: resolve("./bin/t2e"),
  });
  assert.equal(parseQaArgs(["--app=/tmp/custom-t2e"]).app, resolve("/tmp/custom-t2e"));
  assert.throws(() => parseQaArgs(["--unknown"]), /Unknown qa:clean option/);
  assert.throws(() => parseQaArgs(["--app"]), /Pass a binary path/);
});

test("buildCleanEnv strips isolation variables and moves every home lookup to the temp home", () => {
  const env = buildCleanEnv(
    {
      PATH: "/usr/bin",
      HOME: "/Users/real",
      CFFIXED_USER_HOME: "/Users/real",
      T2E_PROFILE_ROOT: "/tmp/old-profile",
      T2E_DEV_INSTANCE: "1",
    },
    "/tmp/qa-home",
  );
  assert.equal(env.HOME, "/tmp/qa-home");
  assert.equal(env.CFFIXED_USER_HOME, "/tmp/qa-home");
  assert.equal(env.PATH, "/usr/bin");
  assert.equal("T2E_PROFILE_ROOT" in env, false);
  assert.equal("T2E_DEV_INSTANCE" in env, false);
});

test("prepareTempHome symlinks keychains, security plist, the Chrome profile list, and optional .ssh only when present", async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), "t2e-qa-fixture-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));

  const realHome = join(fixture, "real-home");
  const baseDir = join(fixture, "tmp");
  await mkdir(join(realHome, "Library/Keychains"), { recursive: true });
  await mkdir(join(realHome, "Library/Preferences"), { recursive: true });
  await writeFile(join(realHome, "Library/Preferences/com.apple.security.plist"), "plist");
  await mkdir(join(realHome, ".ssh"), { recursive: true });
  await mkdir(join(realHome, CHROME_FOLDER), { recursive: true });
  await writeFile(join(realHome, CHROME_FOLDER, "Local State"), "{}");
  await mkdir(baseDir, { recursive: true });

  const withSsh = await prepareTempHome({ realHome, baseDir, ssh: true });
  assert.equal(
    await readlink(join(withSsh, "Library/Keychains")),
    join(realHome, "Library/Keychains"),
  );
  assert.equal(
    await readlink(join(withSsh, "Library/Preferences/com.apple.security.plist")),
    join(realHome, "Library/Preferences/com.apple.security.plist"),
  );
  assert.equal(await readlink(join(withSsh, ".ssh")), join(realHome, ".ssh"));
  assert.equal(
    await readlink(join(withSsh, CHROME_FOLDER, "Local State")),
    join(realHome, CHROME_FOLDER, "Local State"),
  );
  assert.ok(
    (await lstat(join(withSsh, CHROME_FOLDER))).isDirectory(),
    "the Chrome folder itself stays in the temp home so host registration never reaches Chrome",
  );

  const withoutSsh = await prepareTempHome({ realHome, baseDir, ssh: false });
  await assert.rejects(() => lstat(join(withoutSsh, ".ssh")), { code: "ENOENT" });
  assert.equal(
    await readlink(join(withoutSsh, "Library/Keychains")),
    join(realHome, "Library/Keychains"),
  );

  const bareHome = join(fixture, "bare-home");
  await mkdir(bareHome, { recursive: true });
  const withoutChrome = await prepareTempHome({ realHome: bareHome, baseDir, ssh: true });
  await assert.rejects(() => lstat(join(withoutChrome, CHROME_FOLDER)), { code: "ENOENT" });
});

test("cleanupTempHome removes temp dir and deletes matching keychain hash unless --keep is set", async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), "t2e-qa-clean-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));

  const keptHome = join(fixture, "kept");
  await mkdir(join(keptHome, DEV_PROFILE_SUBPATH), { recursive: true });
  const deleted = [];
  const keptResult = await cleanupTempHome(keptHome, {
    keep: true,
    deleteKeychain: (service, account) => deleted.push({ service, account }),
  });
  assert.deepEqual(keptResult, { kept: true, keychainHash: null });
  assert.equal(deleted.length, 0);
  assert.ok((await lstat(keptHome)).isDirectory());

  const removedHome = join(fixture, "removed");
  const profileDir = join(removedHome, DEV_PROFILE_SUBPATH);
  await mkdir(profileDir, { recursive: true });
  const expectedHash = createHash("sha256")
    .update(await realpath(profileDir), "utf8")
    .digest("hex");
  assert.equal(keychainAccountHash(await realpath(profileDir)), expectedHash);

  const removedResult = await cleanupTempHome(removedHome, {
    keep: false,
    deleteKeychain: (service, account) => deleted.push({ service, account }),
  });
  assert.deepEqual(removedResult, { kept: false, keychainHash: expectedHash });
  assert.deepEqual(deleted, [{ service: KEYCHAIN_SERVICE, account: expectedHash }]);
  await assert.rejects(() => lstat(removedHome), { code: "ENOENT" });
});
