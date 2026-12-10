import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { verifyBoundary, verifyKit } from "../integrations/chrome-extension/verify-kit.mjs";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
async function attribution(resources, source) {
  const checks = {
    LICENSE: ["Apache License", "Version 2.0, January 2004", "END OF TERMS AND CONDITIONS"],
    NOTICE: ["t2e (티투이)", "project and its contributors"],
    "TRADEMARK.md": ["own app name and icon", "based on t2e", "compatible with t2e"],
  };
  const evidence = {};
  for (const [file, terms] of Object.entries(checks)) {
    const bytes = await readFile(join(resources, file));
    const original = execFileSync("tar", ["-xOf", source, file]);
    if (!bytes.equals(original) || !terms.every((term) => bytes.toString("utf8").includes(term)))
      throw Error(`Missing or changed ${file} attribution in the distribution`);
    evidence[file] = sha256(bytes);
  }
  return {
    id: "AC-52",
    test: "read source and installed attribution",
    observed:
      "The app and the source archive contained the same Apache-2.0 text, contributor credit, fork branding rules and attribution examples.",
    evidence,
  };
}
async function runPinnedContract(resources) {
  const zip = join(resources, "chrome", "t2e-chrome-extension.zip");
  const packed = (name) => execFileSync("unzip", ["-p", zip, `agent-kit/${name}`]);
  const manifest = await readFile(new URL("../vendor/agent-kit/manifest.json", import.meta.url));
  if (!packed("manifest.json").equals(manifest)) throw Error("Unrecognized packaged Kit manifest");
  const { commit, files, localChanges } = JSON.parse(manifest);
  const entries = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" })
    .trim()
    .split("\n")
    .filter((name) => name.startsWith("agent-kit/"))
    .map((name) => name.slice("agent-kit/".length))
    .sort();
  assert.deepEqual(entries, ["manifest.json", ...Object.keys(files)].sort());
  const temp = await mkdtemp(join(tmpdir(), "t2e-candidate-contract-"));
  try {
    for (const name of entries) {
      const file = join(temp, name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, packed(name));
    }
    await verifyKit(temp);
    const protocol = "packages/browser-core/src/protocol.mjs";
    const { packets, Chunks } = await import(pathToFileURL(join(temp, protocol)).href);
    const hostResults = [];
    for (const [allowed, other] of [
      ["mint", "rose"],
      ["rose", "mint"],
    ]) {
      const receiver = new Chunks();
      const received = [];
      for (const org of [other, allowed]) {
        for (const frame of packets({ org, body: "A".repeat(270_000) })) {
          const item = receiver.accept(frame);
          if (item?.org === allowed) received.push(item.org);
        }
      }
      assert.deepEqual(received, [allowed]);
      hostResults.push(received);
    }
    assert.throws(() => verifyBoundary('import "t2e/product-policy"'), /dependency/i);
    await appendFile(join(temp, protocol), "\n");
    await assert.rejects(
      verifyKit(temp),
      /Hash mismatch: packages\/browser-core\/src\/protocol\.mjs/,
    );
    return {
      id: "AC-56",
      test: "exercise the browser protocol from the extracted extension",
      observed:
        "Two independent hosts accepted their configured organization. The verifier rejected a reverse dependency and a modified byte.",
      evidence: {
        commit,
        localChanges,
        protocolSha256: files[protocol],
        hostResults,
        changedHashRejected: true,
        reversedDependencyRejected: true,
      },
    };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
export async function inspectPackagedContracts(resources, source) {
  return [await attribution(resources, source), await runPinnedContract(resources)];
}
