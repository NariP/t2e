import { createHash, sign } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export async function buildFeed({ pkg, url, version, destination, privateKey }) {
  const address = new URL(url);
  if (address.protocol !== "https:" || address.username || address.password || address.hash)
    throw new Error("Use a public HTTPS package URL.");
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[\w.-]+)?(\+[\w.-]+)?$/u.test(version))
    throw new Error("A release version in semver format is required.");
  const digest = createHash("sha256");
  for await (const block of createReadStream(pkg)) digest.update(block);
  const manifest = JSON.stringify({ product: "t2e", version, url, sha256: digest.digest("hex") });
  const signature = sign("sha256", Buffer.from(manifest), privateKey);
  const stage = await mkdtemp(join(dirname(destination), ".update-"));
  try {
    await writeFile(join(stage, "release.json"), manifest);
    await writeFile(join(stage, "release.json.sig"), signature);
    await rename(stage, destination);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
if (import.meta.main) {
  const [pkg, url, version, destination, key] = process.argv.slice(2);
  if (!key)
    throw new Error(
      "Pass the signed installer path, public HTTPS installer URL, version, new output directory and private key file path.",
    );
  await buildFeed({ pkg, url, version, destination, privateKey: await readFile(key) });
}
