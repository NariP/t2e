import { spawnSync } from "node:child_process";
import { link, lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
function execute(binary, args) {
  const result = spawnSync(binary, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `${binary} failed.`);
  return `${result.stdout}\n${result.stderr}`;
}
export async function packageInstaller({ app, output, team, identity, run = execute }) {
  if (
    !/^[A-Z0-9]{10}$/u.test(team) ||
    !identity.startsWith("Developer ID Installer: ") ||
    !identity.endsWith(` (${team})`)
  )
    throw Error("Provide the release team's Developer ID Installer identity.");
  if (basename(app) !== "t2e.app" || !(await lstat(app)).isDirectory() || !output.endsWith(".pkg"))
    throw Error("Choose the t2e.app bundle and a new .pkg output.");
  const bundle = await realpath(app);
  const metadata = (await run("/usr/bin/codesign", ["--display", "--verbose=4", bundle]))
    .trim()
    .split(/\r?\n/u);
  if (
    !metadata.includes("Identifier=app.t2e.desktop") ||
    !metadata.includes(`TeamIdentifier=${team}`) ||
    !metadata.some(
      (line) =>
        line.startsWith("Authority=Developer ID Application: ") && line.endsWith(` (${team})`),
    )
  )
    throw Error(
      "The app must have the t2e identifier and the release team's Developer ID Application signature.",
    );
  const requirement = `anchor apple generic and identifier "app.t2e.desktop" and certificate leaf[subject.OU] = "${team}" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`;
  await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", `-R=${requirement}`, bundle]);
  const stage = await mkdtemp(join(dirname(output), ".t2e-installer-"));
  try {
    const pkg = join(stage, "t2e.pkg");
    await run("/usr/bin/productbuild", [
      "--component",
      bundle,
      "/Applications",
      "--sign",
      identity,
      pkg,
    ]);
    const receipt = await run("/usr/sbin/pkgutil", ["--check-signature", pkg]);
    if (!receipt.split(/\r?\n/u).some((line) => line.trim().replace(/^1\.\s*/u, "") === identity))
      throw Error("Installer signature does not match the release team.");
    await link(pkg, output);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
if (import.meta.main) {
  const [app, output, team, identity] = process.argv.slice(2);
  if (!identity)
    throw Error(
      "Pass t2e.app, a new .pkg path, Apple team ID and a Developer ID Installer identity.",
    );
  await packageInstaller({ app, output, team, identity });
}
