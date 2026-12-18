import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const SUMS = "SHA256SUMS";
const workflows = { build: "release.yml", checks: "check.yml" };

function latest(runs) {
  return runs
    .filter((run) => run.event === "push" && run.head_branch?.startsWith("release/"))
    .sort((a, b) => b.run_number - a.run_number)[0];
}

export function prebuiltState(runs) {
  const found = Object.keys(workflows).map((name) => [name, latest(runs[name])]);
  const failed = found.find(
    ([, run]) => run?.status === "completed" && run.conclusion !== "success",
  );
  if (failed)
    return { state: "failed", reason: `The ${failed[0]} run ended as ${failed[1].conclusion}.` };
  if (found.some(([, run]) => !run)) return { state: "missing" };
  if (found.some(([, run]) => run.status !== "completed")) return { state: "wait" };
  return { state: "ready", run: latest(runs.build).id };
}

export async function waitForPrebuilt({ read, pause, graceTries = 12, tries = 480 }) {
  let missing = 0;
  for (let i = 0; i < tries; i++) {
    const found = prebuiltState(await read());
    if (found.state === "ready") return found.run;
    if (found.state === "failed")
      throw Error(`${found.reason} Fix it or rerun it, then rerun this job.`);
    if (found.state === "missing" && missing++ >= graceTries)
      throw Error("No prebuilt files for this commit. Push it to a release branch first.");
    await pause();
  }
  throw Error("The release build did not finish in time.");
}

const digest = async (path) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

export async function checksums(dir) {
  const names = (await readdir(dir)).filter((name) => name !== SUMS).sort();
  const lines = await Promise.all(
    names.map(async (name) => `${await digest(join(dir, name))}  ${name}`),
  );
  await writeFile(join(dir, SUMS), `${lines.join("\n")}\n`);
}

export async function verifyPrebuilt(dir, version) {
  const lines = (await readFile(join(dir, SUMS), "utf8")).trim().split("\n");
  const expected = new Map(lines.map((line) => line.split("  ").reverse()));
  for (const name of await readdir(dir))
    if (name !== SUMS && !expected.has(name)) throw Error(`Unexpected release file: ${name}`);
  for (const [name, sum] of expected)
    if ((await digest(join(dir, name))) !== sum) throw Error(`Release checksum mismatch: ${name}`);
  for (const suffix of [".dmg", ".app.tar.gz", "latest.json"])
    if (![...expected.keys()].some((name) => name.endsWith(suffix)))
      throw Error(`Missing release file: ${suffix}`);
  const feed = JSON.parse(await readFile(join(dir, "latest.json"), "utf8"));
  if (feed.version !== version)
    throw Error(`The prebuilt version ${feed.version} is not the tagged version ${version}.`);
}

async function readRuns() {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_TOKEN } = process.env;
  const pairs = Object.entries(workflows).map(async ([name, file]) => {
    const url = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/workflows/${file}/runs?head_sha=${GITHUB_SHA}&per_page=100`;
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw Error(`Could not read the ${name} runs: ${response.status}`);
    return [name, (await response.json()).workflow_runs];
  });
  return Object.fromEntries(await Promise.all(pairs));
}

if (import.meta.main) {
  const [command, dir, version] = process.argv.slice(2);
  try {
    if (command === "wait") {
      const run = await waitForPrebuilt({ read: readRuns, pause: () => sleep(15000) });
      await writeFile(process.env.GITHUB_OUTPUT, `run=${run}\n`, { flag: "a" });
    } else if (command === "checksums" && dir) await checksums(dir);
    else if (command === "verify" && dir && version) await verifyPrebuilt(dir, version);
    else throw Error("Use wait, checksums <dir> or verify <dir> <version>.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
