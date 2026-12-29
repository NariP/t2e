import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return files(join(dir, e.name));
    if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) return [join(dir, e.name)];
    return [];
  });

const HIDDEN_KEPT_SITES = 2;

test("desktop UI screens kept mounted while hidden only go down", () => {
  const kept = [
    "desktop-ui/src/components/workbench.tsx",
    "desktop-ui/src/components/project-desk.tsx",
  ].flatMap(
    (file) =>
      readFileSync(file, "utf8").match(/<Activity\b|hidden=\{[^}]*(active|scope)[^}]*\}/g) ?? [],
  );
  assert.ok(
    kept.length <= HIDDEN_KEPT_SITES,
    `${kept.length} hidden mounted screens (limit ${HIDDEN_KEPT_SITES}): ${kept.join(" ")}`,
  );
});
