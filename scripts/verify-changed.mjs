import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { ensureCargoConfig } from "./cargo-target.mjs";
import { sourceStamp } from "./source-snapshot.mjs";
import { discoverNodeTests } from "./test-batches.mjs";
import {
  changedTestPlan,
  gitPaths,
  nodeTestPath,
  readPlanningSources,
} from "./verify-changed-plan.mjs";

const { values } = parseArgs({
  options: {
    base: { type: "string" },
    head: { type: "string" },
    plan: { type: "boolean" },
    json: { type: "boolean" },
  },
});
if (values.head && !(values.plan || values.json)) throw Error("--head is for planning only");
const revision = (ref) =>
  execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], {
    encoding: "utf8",
  }).trim();
const [base, head] = [
  values.base
    ? revision(values.base)
    : execFileSync("git", ["merge-base", "main", "HEAD"], { encoding: "utf8" }).trim(),
  values.head ? revision(values.head) : undefined,
];
const changes = new Set(
  gitPaths("diff", "--name-only", "--no-renames", "-z", base, ...(head ? [head] : []), "--"),
);
if (!head) {
  for (const file of gitPaths("ls-files", "--others", "--exclude-standard", "-z"))
    changes.add(file);
}
const sources = await readPlanningSources();
const files = head
  ? gitPaths("ls-tree", "-r", "--name-only", "-z", head)
  : await discoverNodeTests();
const tests = files.filter((file) => nodeTestPath.test(file) && !isAbsolute(file)).sort();
const plan = changedTestPlan(sources, tests, [...changes].sort());
const selected = plan.tests.filter(({ run }) => run).map(({ file }) => file);
if (values.json) {
  console.log(JSON.stringify(plan));
} else {
  for (const { file, run, reason } of plan.tests)
    console.log(`${run ? "RUN " : "SKIP"} ${file} — ${reason}`);
  for (const manifest of plan.crates) console.log(`RUN  ${manifest} — Rust crate affected`);
  if (!values.plan) {
    ensureCargoConfig();
    const stamp = await sourceStamp();
    const env = { ...process.env, T2E_TEST_BASE_LOAD: String(loadavg()[0]) };
    const steps = [
      [process.execPath, "scripts/toolchain.mjs", "format"],
      ["pnpm", "lint"],
      ["pnpm", "typecheck"],
    ];
    if (plan.changes.some((file) => /^(?:desktop-ui\/src|addons)\/.+\.tsx?$/u.test(file)))
      steps.push(["pnpm", "compiler:report"]);
    const preflight = steps.length;
    if (selected.length)
      steps.push([process.execPath, "scripts/test.mjs", "--prepare", ...selected]);
    if (plan.crates.length)
      steps.push([process.execPath, "scripts/toolchain.mjs", "verify-crates", ...plan.crates]);
    let exit = 0;
    for (const [index, [program, ...args]] of steps.entries()) {
      const result = spawnSync(program, args, { stdio: "inherit", env });
      if (result.error) throw result.error;
      exit ||= result.status ?? 1;
      if (exit && index < preflight) break;
    }
    const end = await sourceStamp();
    if (stamp.sourceSha256 !== end.sourceSha256)
      throw Error("Source changed during verification. Rerun on a stable snapshot.");
    const folder = ".out/verification/changed";
    await mkdir(folder, { recursive: true });
    await writeFile(
      `${folder}/${stamp.sourceSha256}.json`,
      JSON.stringify({ ...stamp, changes: plan.changes, selected, exit }),
    );
    process.exitCode = exit;
  }
}
