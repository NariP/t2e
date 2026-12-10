import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

const roots = [
  "src-tauri/src",
  "integrations/agent-bridge",
  "integrations/chrome-extension",
  "integrations/chrome-host/src",
];
const host = /https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/g;
const neutral =
  /^(?:localhost|127\.0\.0\.1|[a-z0-9-]+\.(?:example|test|invalid)|example\.(?:com|org|net))$/;
const allowed = JSON.parse(await readFile("quality/core-hosts.json", "utf8"));

async function sources() {
  const files = [];
  for (const root of roots)
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      if (
        entry.isFile() &&
        /\.(rs|ts|mjs|js)$/.test(entry.name) &&
        !/(_tests?\.rs|^tests\.rs|\.test\.)/.test(entry.name) &&
        !/node_modules|\/tests\//.test(path)
      )
        files.push(path);
    }
  return files.sort();
}

test("core code gains no new site addresses; existing ones only shrink", async () => {
  const found = {};
  for (const file of await sources()) {
    let text = await readFile(file, "utf8");
    if (file.endsWith(".rs")) text = text.split("#[cfg(test)]")[0];
    const hosts = [...text.matchAll(host)].map((m) => m[1]).filter((h) => !neutral.test(h));
    if (hosts.length) found[file] = [...new Set(hosts)].sort();
  }
  for (const [file, hosts] of Object.entries(found)) {
    const known = allowed[file] ?? [];
    const added = hosts.filter((h) => !known.includes(h));
    assert.deepEqual(
      added,
      [],
      `${file} names a site in core code; move it into a connector or add-on declaration`,
    );
  }
  for (const [file, hosts] of Object.entries(allowed)) {
    const left = found[file] ?? [];
    assert.deepEqual(
      hosts.filter((h) => !left.includes(h)),
      [],
      `${file} no longer names these sites; remove them from quality/core-hosts.json`,
    );
  }
});
