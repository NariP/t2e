import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { packageInstaller } from "../../scripts/package-installer.mjs";
test("first-install candidate requires the product's signed app and expected team before packaging for Applications", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "t2e-install-ci-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = join(root, "t2e.app");
  const out = join(root, "candidate.pkg");
  const team = "ABC1234567";
  await mkdir(app);
  const calls = [];
  let signer = team;
  const run = async (bin, args) => {
    calls.push([bin, ...args]);
    if (bin.endsWith("codesign") && args.includes("--display"))
      return `Identifier=app.t2e.desktop\nAuthority=Developer ID Application: Fixture (${signer})\nTeamIdentifier=${signer}\n`;
    if (bin.endsWith("productbuild")) await writeFile(args.at(-1), "isolated fixture installer");
    if (bin.endsWith("pkgutil")) return `1. Developer ID Installer: Fixture (${signer})\n`;
    return "";
  };
  const options = {
    app,
    output: out,
    team,
    identity: `Developer ID Installer: Fixture (${team})`,
    run,
  };
  signer = "OTHER12345";
  await assert.rejects(packageInstaller(options), /team|Developer ID/);
  assert.equal(
    calls.some((c) => c[0].endsWith("productbuild")),
    false,
  );
  signer = team;
  await packageInstaller(options);
  assert.equal(await readFile(out, "utf8"), "isolated fixture installer");
  const build = calls.find((c) => c[0].endsWith("productbuild"));
  assert.deepEqual(build.slice(1, 4), ["--component", await realpath(app), "/Applications"]);
  assert.equal(
    calls.some((c) => c[0].endsWith("/installer")),
    false,
  );
  await assert.rejects(packageInstaller(options), /EEXIST|already exists/);
});
