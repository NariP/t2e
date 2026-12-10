import { execFileSync } from "node:child_process";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { act, folder, organizations } from "./conversation-helpers.mjs";

export const ACCOUNT = "6f1c2a7e-0b3d-4e59-8a21-7c4d9e0f1a2b";
export const OTHER = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
export const TOKEN = "synthetic-git-token";
export const header = (token) =>
  `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;

export const gitDirectory = {
  ...organizations,
  accounts: [
    {
      id: ACCOUNT,
      owner: "personal",
      scope: ["personal"],
      label: "Personal GitHub",
      service: "https://github.com",
      kind: "api-key",
      archived: false,
    },
    {
      id: OTHER,
      owner: "company",
      scope: ["company"],
      label: "Company GitHub",
      service: "https://github.com",
      kind: "api-key",
      archived: false,
    },
  ],
  git: {
    profiles: [
      {
        id: "personal-profile",
        org: "personal",
        name: "Personal Author",
        email: "author@example.invalid",
        account: ACCOUNT,
      },
      {
        id: "company-profile",
        org: "company",
        name: "Company Author",
        email: "company@example.invalid",
        account: OTHER,
      },
    ],
    bindings: [
      { org: "personal", repository: null, profile: "personal-profile" },
      { org: "company", repository: null, profile: "company-profile" },
    ],
  },
};

export function git(dir, ...args) {
  return execFileSync("/usr/bin/git", args, {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: "/bin:/usr/bin",
      HOME: dir,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Seed",
      GIT_AUTHOR_EMAIL: "seed@example.invalid",
      GIT_COMMITTER_NAME: "Seed",
      GIT_COMMITTER_EMAIL: "seed@example.invalid",
    },
  }).trim();
}

export async function repository(app, name = "sample-app", org = "personal") {
  const path = await folder(app, name, { "README.md": "base\n" });
  const bare = join(app.root, "fixture-remote.git");
  await mkdir(bare, { recursive: true });
  git(bare, "init", "--bare", "-q", "-b", "main");
  git(path, "init", "-q", "-b", "main");
  git(path, "add", "README.md");
  git(path, "commit", "-qm", "base");
  git(path, "push", "-q", bare, "main");
  git(path, "remote", "add", "origin", "https://github.com/demo/example.git");
  const project = await act(app, { kind: "connectProject", org, path });
  return { path, bare, project: project.id };
}

export async function fakeClis(root, names, responses) {
  const bin = join(root, "fixture-bin");
  await mkdir(bin, { recursive: true });
  const script = join(root, "fixture-cli.mjs");
  await writeFile(
    script,
    `import { appendFileSync, readFileSync } from "node:fs";
const [name, ...args] = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(root, "fixture-cli-calls.jsonl"))}, JSON.stringify({ name, args }) + "\\n");
const rows = JSON.parse(readFileSync(${JSON.stringify(join(root, "fixture-cli.json"))}, "utf8"));
const same = (want, got) => want.length === got.length && want.every((w, i) => w === "*" || w === got[i]);
const row = rows.find((r) => r.cli === name && same(r.args, args));
if (!row) {
  process.stderr.write("unexpected fixture CLI call");
  process.exit(1);
}
process.stdout.write(typeof row.out === "string" ? row.out : JSON.stringify(row.out));
`,
  );
  for (const name of names) {
    const path = join(bin, name);
    await writeFile(path, `#!/bin/sh\nexec "${process.execPath}" "${script}" ${name} "$@"\n`);
    await chmod(path, 0o755);
  }
  await writeFile(join(root, "fixture-cli.json"), JSON.stringify(responses));
  return bin;
}
