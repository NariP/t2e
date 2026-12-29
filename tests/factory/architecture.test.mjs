import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  inspectBiomeIgnoreBudget,
  inspectComments,
  inspectSources,
} from "../../scripts/architecture.mjs";
import { gitResult } from "../support/git.mjs";

test("static checks distinguish actual runtime cycles, product SDK coupling and suppression comments from literal strings or type-only edges", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "t2e-structure-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "features"));
  const write = (name, code) => writeFile(join(dir, "features", name), code);
  await write(
    "policy.ts",
    'import type {View} from "./screen"; export type State = View; export const site="https://example.invalid/";',
  );
  await write(
    "screen.ts",
    'import {site} from "./policy"; export type View = string; export const label = site;',
  );
  assert.deepEqual(await inspectSources(dir), []);
  await write(
    "policy.ts",
    'import {label} from "./screen"; import {invoke} from "@tauri-apps/api/core"; /* biome-ignore lint: hide */ export const site = label;',
  );
  const faults = await inspectSources(dir);
  assert.ok(faults.some((v) => v.includes("cycle")));
  assert.ok(faults.some((v) => v.includes("policy imports host")));
  assert.ok(faults.some((v) => v.includes("comment")));
});
test("policy source follows renamed, namespace and literal dynamic imports through barrels, retaining type-only and unrelated dependencies", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "t2e-policy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const put = (name, source) => writeFile(join(dir, name), source);
  await put("adapter.ts", 'import {invoke as send} from "@tauri-apps/api/core"; export {send};');
  await put("barrel.ts", 'export * from "./adapter";');
  await put(
    "policy.ts",
    'import type * as API from "./barrel"; export type Read = typeof API.send;',
  );
  assert.deepEqual(await inspectSources(dir), []);
  for (const block of [
    'import {send as perform} from "./barrel"; export {perform};',
    'import * as store from "./barrel"; export {store};',
    'export const open=()=>import("./barrel");',
  ]) {
    await put("policy.ts", block);
    const errors = await inspectSources(dir);
    assert.ok(
      errors.some(
        (error) =>
          error.includes("policy.ts") &&
          error.includes("barrel.ts") &&
          error.includes("@tauri-apps/api/core"),
      ),
    );
  }
});

test("domain policies reject ambiguous nested selections and the type gate rejects an incomplete value return", async (t) => {
  const { spawnSync } = await import("node:child_process");
  const { resolve } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "policy-gates-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { copyFile } = await import("node:fs/promises");
  await copyFile("biome.json", join(dir, "biome.json"));
  await mkdir(join(dir, "desktop-ui/src/features/organizations"), { recursive: true });
  await mkdir(join(dir, "desktop-ui/src/features/workspace"), { recursive: true });
  gitResult(dir, "init", "--quiet");
  const lint = async (file, body) => {
    await writeFile(join(dir, file), body);
    return spawnSync(resolve("node_modules/.bin/biome"), ["lint", file], {
      cwd: dir,
      encoding: "utf8",
    });
  };
  const domain = "desktop-ui/src/features/organizations/policy.ts";
  const input = "export const select=(a:boolean,b:boolean)=>a?1:b?2:3;";
  const good = "export const select=(a:boolean,b:boolean)=>{if(a)return 1;return b?2:3;};";
  assert.equal((await lint(domain, good)).status, 0);
  const bad = await lint(domain, input);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /noNestedTernary/);
  const ui = await lint("desktop-ui/src/features/workspace/Thread.tsx", input);
  assert.equal(ui.status, 1);
  assert.match(ui.stderr, /noNestedTernary/);
  await writeFile(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      extends: resolve("tsconfig.json"),
      compilerOptions: { types: [], lib: ["ES2023"] },
      include: [],
      files: ["check.ts"],
    }),
  );
  const typecheck = () =>
    spawnSync(resolve("node_modules/.bin/tsc"), ["-p", join(dir, "tsconfig.json")], {
      encoding: "utf8",
    });
  await writeFile(
    join(dir, "check.ts"),
    "export function pick(flag:boolean){if(flag)return 1;return null}",
  );
  assert.equal(typecheck().status, 0);
  await writeFile(join(dir, "check.ts"), "export function pick(flag:boolean){if(flag)return 1;}");
  const missing = typecheck();
  assert.notEqual(missing.status, 0);
  assert.match(missing.stdout + missing.stderr, /TS7030/);
});

test("comment check outside the strict source tree keeps only lint suppressions with a reason, type references and licence lines", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "t2e-comments-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const put = async (name, source) => {
    await writeFile(join(dir, name), source);
    return join(dir, name);
  };
  const allowed = [
    await put(
      "allowed.tsx",
      '/// <reference types="vite/client" />\n// SPDX-License-Identifier: Apache-2.0\nexport const url = "https://example.invalid/a//b /* no */";\n// biome-ignore lint/a11y/useMediaCaption: generated audio has no captions\nexport const A = () => <audio />;\n',
    ),
    await put("allowed.css", '.a { content: "/* not a comment */"; }\n'),
  ];
  assert.deepEqual(await inspectComments(allowed), []);
  const faults = await inspectComments([
    await put("explain.ts", "// explains the next line\nexport const a = 1;\n"),
    await put("jsx.tsx", "export const B = () => <div>{/* note */}</div>;\n"),
    await put("bare.ts", "// biome-ignore lint/style/useConst:\nexport let c = 1;\n"),
    await put("style.css", "/* section */\n.b { color: red; }\n"),
  ]);
  assert.deepEqual(
    faults.map((v) => v.replace(`${dir}/`, "")),
    [
      "explain.ts:1 unreviewed source comment",
      "jsx.tsx:1 unreviewed source comment",
      "bare.ts:1 unreviewed source comment",
      "style.css:1 unreviewed source comment",
    ],
  );
});

test("inspectBiomeIgnoreBudget enforces upper bound on biome-ignore directives", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "t2e-biome-budget-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, "one.tsx");
  const second = join(dir, "two.ts");
  await writeFile(
    first,
    "export function A() {\n  return <div>{/* biome-ignore lint/a11y/useMediaCaption: x */}</div>;\n}\n",
  );
  await writeFile(
    second,
    "// biome-ignore lint/suspicious/noExplicitAny: x\nexport const x = 1;\n",
  );

  const ok = await inspectBiomeIgnoreBudget([first, second], 2);
  assert.equal(ok.count, 2);
  assert.deepEqual(ok.issues, []);

  const over = await inspectBiomeIgnoreBudget([first, second], 1);
  assert.equal(over.count, 2);
  assert.equal(over.issues.length, 1);
  assert.match(over.issues[0], /biome-ignore budget exceeded \(2\/1/);
});

test("a feature file may import an existing shared lib module by relative path, and a missing one is reported", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "t2e-structure-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "features", "area"), { recursive: true });
  await mkdir(join(dir, "lib"));
  await writeFile(join(dir, "lib", "words.ts"), "export const words = [];");
  const list = join(dir, "features", "area", "list.ts");
  await writeFile(list, 'import {words} from "../../lib/words.ts"; export const list = words;');
  assert.deepEqual(await inspectSources(join(dir, "features")), []);
  await writeFile(list, 'import {words} from "../../lib/missing.ts"; export const list = words;');
  const faults = await inspectSources(join(dir, "features"));
  assert.ok(faults.some((v) => v.includes("unresolved import ../../lib/missing.ts")));
});
