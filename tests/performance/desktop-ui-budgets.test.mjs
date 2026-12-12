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

const WHOLE_STORE_SITES = 0;
const HIDDEN_KEPT_SITES = 2;

test("whole-store subscriptions in the desktop UI only go down", () => {
  const sites = files("desktop-ui/src").flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .map((line, index) => [line, `${file}:${index + 1}`])
      .filter(
        ([line]) =>
          /\b(useWorkspaceSnapshot|useWorkspace|useBotWorkspace)\(/.test(line) &&
          !/export function|function use(Workspace|BotWorkspace)/.test(line),
      )
      .map(([, site]) => site),
  );
  assert.ok(
    sites.length <= WHOLE_STORE_SITES,
    `${sites.length} whole-store subscriptions (limit ${WHOLE_STORE_SITES}): ${sites.join(" ")}`,
  );
  assert.equal(sites.length, WHOLE_STORE_SITES, `Lower WHOLE_STORE_SITES to ${sites.length}`);
});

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
