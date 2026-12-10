import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../../", import.meta.url));
const kit = join(root, "vendor/agent-kit-mobile");
const output = join(root, ".out/simulator");
await mkdir(output, { recursive: true });
await build({
  entryPoints: [join(root, "integrations/simulator/host.mjs")],
  outfile: join(output, "host.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
});
await copyFile(join(root, "integrations/simulator/agent.mjs"), join(output, "agent.mjs"));
for (const name of ["LICENSE", "NOTICE", "manifest.json"])
  await copyFile(join(kit, name), join(output, name));
for (const name of ["LICENSE", "NOTICE", "LICENSE-APACHE-2.0"])
  await copyFile(join(kit, "packages/mobile-ios/third-party", name), join(output, `ios-${name}`));
if (process.platform === "darwin") {
  await mkdir(join(root, ".out/swift-cache"), { recursive: true });
  for (const [source, name] of [
    ["touch-helper", "touch"],
    ["screencapture-helper", "capture"],
    ["device-chrome", "chrome"],
  ]) {
    const path = join(kit, "packages/mobile-ios/native", `${source}.swift`);
    const stamp = join(root, ".out/swift-cache", `${name}.input`);
    const fingerprint = JSON.stringify([
      process.arch,
      (await readFile(path)).toString("base64"),
      execFileSync("/usr/bin/xcrun", ["swiftc", "--version"], { encoding: "utf8" }),
    ]);
    if (
      (await readFile(stamp, "utf8").catch(() => "")) === fingerprint &&
      (await readFile(join(output, name)).then(
        () => true,
        () => false,
      ))
    )
      continue;
    execFileSync(
      "/usr/bin/xcrun",
      [
        "swiftc",
        "-module-cache-path",
        join(root, ".out/swift-cache"),
        "-O",
        path,
        "-o",
        join(output, name),
      ],
      { stdio: "inherit" },
    );
    await writeFile(stamp, fingerprint);
  }
}
