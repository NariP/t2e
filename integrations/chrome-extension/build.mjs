import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifyKit } from "./verify-kit.mjs";

const source = dirname(fileURLToPath(import.meta.url));
const root = resolve(source, "../..");
export async function buildExtension(output = join(root, ".out")) {
  const kit = join(root, "vendor/agent-kit");
  await verifyKit(kit);
  await mkdir(output, { recursive: true });
  const temp = await mkdtemp(join(output, ".packing-"));
  const folder = join(temp, "chrome-extension");
  const directory = join(output, "chrome-extension");
  const archive = join(output, "t2e-chrome-extension.zip");
  const identity = JSON.parse(await readFile(join(source, "identity.json"), "utf8"));
  try {
    await mkdir(folder);
    await mkdir(join(folder, "_locales", "en"), { recursive: true });
    await mkdir(join(folder, "_locales", "ko"), { recursive: true });
    for (const file of [
      "_locales/en/messages.json",
      "_locales/ko/messages.json",
      "client.mjs",
      "open-tab.mjs",
      "wake-tabs.mjs",
      "control.mjs",
      "control-tabs.mjs",
      "background.mjs",
      "page-actions.mjs",
      "selected-tab.mjs",
      "popup-page.mjs",
      "billing-menu.mjs",
      "billing-selection.mjs",
      "icon.png",
      "popup.mjs",
      "popup.css",
      "popup.html",
    ])
      await copyFile(join(source, file), join(folder, file));
    const lists = JSON.parse(await readFile(join(source, "recognition.json"), "utf8"));
    await writeFile(join(folder, "recognition.mjs"), `export default ${JSON.stringify(lists)};\n`);
    await writeFile(join(folder, "identity.mjs"), `export default ${JSON.stringify(identity)};\n`);
    const billing = JSON.parse(
      await readFile(join(root, "addons/billing-console/artifact.json"), "utf8"),
    );
    await writeFile(
      join(folder, "billing-pages.mjs"),
      `export const pages = ${JSON.stringify(billing.pages ?? [])};\n`,
    );
    await copyFile(
      join(root, "desktop-ui/src/features/browser/procedure-document.mjs"),
      join(folder, "procedure.mjs"),
    );
    await cp(kit, join(folder, "agent-kit"), { recursive: true });
    for (const file of ["LICENSE", "NOTICE"]) await copyFile(join(root, file), join(folder, file));
    await writeFile(
      join(folder, "protocol.mjs"),
      "export { PROTOCOL, httpUrl } from './agent-kit/packages/browser-core/src/protocol.mjs';\n",
    );
    const kitSource = await readFile(join(source, "kit.mjs"), "utf8");
    await writeFile(
      join(folder, "kit.mjs"),
      kitSource.replaceAll("../../vendor/agent-kit/", "./agent-kit/"),
    );
    const manifest = {
      manifest_version: 3,
      default_locale: "en",
      minimum_chrome_version: "125",
      name: "T2E Browser",
      version: "0.2.0",
      description: "Pair this Chrome profile with your local T2E desktop app.",
      optional_permissions: ["scripting"],
      permissions: [
        "nativeMessaging",
        "storage",
        "activeTab",
        "alarms",
        "contextMenus",
        "debugger",
        "tabs",
        "tabGroups",
      ],
      background: { service_worker: "background.mjs", type: "module" },
      action: {
        default_popup: "popup.html",
        default_title: "T2E Browser",
        default_icon: "icon.png",
      },
      icons: { 128: "icon.png" },
      key: identity.publicKey,
    };
    await writeFile(join(folder, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const tempArchive = join(temp, "extension.zip");
    const files = (await readdir(folder, { withFileTypes: true, recursive: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
      .sort();
    const epoch = new Date("2000-01-01T00:00:00Z");
    await Promise.all(
      files.map(async (file) => {
        const target = join(folder, file);
        await chmod(target, 0o644);
        await utimes(target, epoch, epoch);
      }),
    );
    execFileSync("zip", ["-X", "-q", tempArchive, "-@"], {
      cwd: folder,
      input: `${files.join("\n")}\n`,
      env: { PATH: process.env.PATH, TZ: "UTC" },
    });
    await rm(directory, { recursive: true, force: true });
    await rename(folder, directory);
    await rename(tempArchive, archive);
    return { directory, archive, identity };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { archive } = await buildExtension();
  process.stdout.write(`${archive}\n`);
}
