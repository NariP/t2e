import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { RUST_TEST_FILE, split } from "./rust-test-code.mjs";

const RUST_ROOT = "src-tauri/src";
const SCREEN_ROOT = "desktop-ui/src/components";
const HIDDEN_KEPT_FILES = ["workbench.tsx", "project-desk.tsx"];
const THIS = "scripts/performance-guard.mjs";

export const RULES = {
  mainThreadCommands: ["pet_drag", "speech_input_start", "speech_input_stop"],
  hiddenKeptScreens: 2,
  pooled: {
    "git_pool::acquire(": [
      "organizations/git_actions.rs",
      "organizations/git_routing.rs",
      "organizations/project_git.rs",
      "artifacts/git.rs",
    ],
    "git_pool::acquire_until(": ["organizations/gh_login.rs"],
    "git_pool::query(": [
      "organizations/renderer_git.rs",
      "renderer/discovery.rs",
      "renderer/deployment/connectors.rs",
      "artifacts/resources.rs",
    ],
  },
};

const COMMAND = /#\[tauri::command([^\]]*)\]\s*(?:pub(?:\(\w+\))?\s+)?(async\s+)?fn\s+(\w+)/gu;
const HIDDEN_KEPT = /<Activity\b|hidden=\{[^}]*(?:active|scope)[^}]*\}/gu;
const SLOT = /git_pool::(?:acquire|acquire_until|query)\(/u;

function commandProblems(product, allowed) {
  const found = new Map();
  for (const { name, code } of product)
    for (const [, args, mode, command] of code.matchAll(COMMAND))
      if (!mode && !/\basync\b/u.test(args)) found.set(command, name);
  return [
    ...[...found]
      .filter(([command]) => !allowed.includes(command))
      .map(
        ([command, name]) =>
          `${command} (${name}) runs on the main thread: make the command async so files, the database and processes stay off it.`,
      ),
    ...allowed
      .filter((command) => !found.has(command))
      .map(
        (command) =>
          `${command} no longer runs on the main thread: remove it from mainThreadCommands in ${THIS}.`,
      ),
  ];
}

function hiddenKeptProblems(screens, ceiling) {
  const kept = screens.flatMap(({ name, text }) =>
    [...text.matchAll(HIDDEN_KEPT)].map(([site]) => `${name} ${site}`),
  );
  const count = `${kept.length} screen(s) stay mounted while hidden`;
  if (kept.length > ceiling) return [`${count}, ceiling ${ceiling}: ${kept.join(", ")}`];
  if (kept.length < ceiling)
    return [
      `${count}, ceiling still ${ceiling}: lower hiddenKeptScreens in ${THIS} to ${kept.length}.`,
    ];
  return [];
}

function poolProblems(product, pooled) {
  const code = new Map(product.map((file) => [file.name, file.code]));
  const lost = Object.entries(pooled).flatMap(([call, names]) =>
    names
      .filter((name) => !code.get(name)?.includes(call))
      .map(
        (name) => `${name} no longer calls ${call}: git and gh children share the pool's slots.`,
      ),
  );
  const bare = product
    .filter(({ code: text }) => text.includes("git_pool::command(") && !SLOT.test(text))
    .map(
      ({ name }) =>
        `${name} builds a git command without a pool slot: take one with git_pool::acquire() or run it with git_pool::query().`,
    );
  return [...lost, ...bare];
}

export function inspect({ rust, screens }, rules = RULES) {
  const product = rust
    .filter(({ name }) => !RUST_TEST_FILE.test(name))
    .map(({ name, text }) => ({ name, code: split(name, text).product }));
  return [
    ...commandProblems(product, rules.mainThreadCommands),
    ...hiddenKeptProblems(screens, rules.hiddenKeptScreens),
    ...poolProblems(product, rules.pooled),
  ];
}

async function main() {
  const names = (await readdir(RUST_ROOT, { recursive: true })).filter((name) =>
    name.endsWith(".rs"),
  );
  const read = (root) => async (name) => ({ name, text: await readFile(join(root, name), "utf8") });
  const problems = inspect({
    rust: await Promise.all(names.sort().map(read(RUST_ROOT))),
    screens: await Promise.all(HIDDEN_KEPT_FILES.map(read(SCREEN_ROOT))),
  });
  for (const problem of problems) console.error(problem);
  console.log(
    `Performance guard: ${problems.length} problem(s). ${RULES.mainThreadCommands.length} main-thread command(s), ${RULES.hiddenKeptScreens} screen(s) kept mounted while hidden.`,
  );
  if (problems.length) process.exitCode = 1;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
