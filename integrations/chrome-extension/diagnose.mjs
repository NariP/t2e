import { createHash } from "node:crypto";
import { constants, realpathSync } from "node:fs";
import { access, lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import identity from "./identity.json" with { type: "json" };

async function read(file, check) {
  try {
    return await check(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    return error.code === "ENOENT" ? "missing" : "unreadable";
  }
}
export async function diagnose({ extension, host, socket }) {
  const extensionStatus = await read(join(extension, "manifest.json"), (manifest) => {
    const hash = createHash("sha256")
      .update(Buffer.from(manifest.key, "base64"))
      .digest("hex")
      .slice(0, 32);
    const id = [...hash].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join("");
    return id === identity.extensionId ? "matches" : "wrong-identity";
  });
  const hostStatus = await read(host, async (manifest) => {
    if (
      manifest.name !== identity.host ||
      manifest.type !== "stdio" ||
      JSON.stringify(manifest.allowed_origins) !==
        JSON.stringify([`chrome-extension://${identity.extensionId}/`])
    )
      return "wrong-identity";
    if (typeof manifest.path !== "string" || !isAbsolute(manifest.path))
      return "invalid-executable";
    try {
      await access(manifest.path, constants.X_OK);
      return "registered";
    } catch {
      return "invalid-executable";
    }
  });
  let socketStatus;
  try {
    socketStatus = (await lstat(socket)).isSocket() ? "present" : "wrong-file-type";
  } catch (error) {
    socketStatus = error.code === "ENOENT" ? "missing" : "unreadable";
  }
  return { extension: extensionStatus, nativeHost: hostStatus, socket: socketStatus };
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const profile =
    process.env.T2E_PROFILE_ROOT || join(homedir(), "Library/Application Support/app.t2e.desktop");
  const registry = process.env.T2E_PROFILE_ROOT
    ? join(profile, "chrome/NativeMessagingHosts")
    : join(homedir(), "Library/Application Support/Google/Chrome/NativeMessagingHosts");
  const report = await diagnose({
    extension: process.argv[2] || ".out/chrome-extension",
    host: join(registry, `${identity.host}.json`),
    socket: join(profile, "chrome/browser.sock"),
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (Object.values(report).some((value) => !["matches", "registered", "present"].includes(value)))
    process.exitCode = 1;
}
