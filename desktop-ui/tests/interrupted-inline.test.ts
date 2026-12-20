import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const src = resolve(import.meta.dirname, "../src");
const read = (file: string) => readFileSync(resolve(src, file), "utf8");

test("interrupted work is reported only inside the conversation, without a banner above it", () => {
  for (const file of [
    "components/session-banners.tsx",
    "components/project-workspace.tsx",
    "components/today-workspace.tsx",
    "lib/p2-commands.ts",
  ])
    assert.doesNotMatch(read(file), /Interrupted|interrupted-work/u, file);
  assert.doesNotMatch(read("components/session-banners.css"), /is-interrupted/u);
  assert.match(read("components/session-banners.tsx"), /export function BuildLockBanner/u);
});
