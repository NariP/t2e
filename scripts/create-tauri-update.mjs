import { lstat, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

function validVersion(version) {
  if (typeof version !== "string") return false;
  const match =
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.exec(
      version,
    );
  return match && !match[1]?.split(".").some((part) => /^0\d+$/u.test(part));
}

function validDate(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return false;
  const match =
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u.exec(
      value,
    );
  return match && new Date(match[1]).toISOString().startsWith(match[1]);
}

async function artifact({ url, signature } = {}) {
  const address = typeof url === "string" && URL.parse(url);
  if (
    !address ||
    address.protocol !== "https:" ||
    address.username ||
    address.password ||
    url.includes("#") ||
    /[\s\\]/u.test(url)
  )
    throw new Error("Use a public HTTPS update URL.");
  if (typeof signature !== "string") throw new Error("An update signature is required.");
  const value = signature.endsWith(".sig") ? await readFile(signature, "utf8") : signature;
  if (!value.trim()) throw new Error("An update signature is required.");
  return { url, signature: value.trim() };
}

export async function buildTauriFeed({
  version,
  notes = "",
  pubDate = new Date().toISOString(),
  platforms,
  destination,
}) {
  if (!validVersion(version)) throw new Error("A release version in semver format is required.");
  if (!validDate(pubDate)) throw new Error("Provide an ISO timestamp with a timezone.");
  if (typeof notes !== "string") throw new Error("Release notes must be text.");
  if (
    !platforms ||
    typeof platforms !== "object" ||
    Array.isArray(platforms) ||
    !Object.keys(platforms).length
  )
    throw new Error("Provide at least one platform.");
  const entries = [];
  for (const [name, input] of Object.entries(platforms)) {
    if (!name.trim()) throw new Error("A platform name is required.");
    entries.push([name, await artifact(input)]);
  }
  const manifest = { version, notes, pub_date: pubDate, platforms: Object.fromEntries(entries) };
  const stage = await mkdtemp(join(dirname(destination), ".tauri-update-"));
  try {
    await writeFile(join(stage, "latest.json"), JSON.stringify(manifest, null, 2));
    const existing = await lstat(destination).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (existing) throw new Error("The update destination already exists.");
    await rename(stage, destination);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [input, destination] = process.argv.slice(2);
  if (!destination) throw new Error("Pass a release JSON file and a new output directory.");
  await buildTauriFeed({ ...JSON.parse(await readFile(input, "utf8")), destination });
}
