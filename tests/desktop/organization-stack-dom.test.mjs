import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { bindConnector } from "../../src/features/organizations/connector-policy.ts";
import { emptyDirectory, saveAccount } from "../../src/features/organizations/policy.ts";
import { pullConnector } from "../../src/features/organizations/pr-stack.ts";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("merged parent restack explicitly reviews local rebase, lease-checked publish and GitHub base change", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "stack-project");
  const bare = join(host.root, "fixture-remote.git");
  await mkdir(repo);
  await mkdir(bare);
  const git = (dir, ...args) =>
    execFileSync("/usr/bin/git", args, {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: "/bin:/usr/bin", HOME: host.root, GIT_CONFIG_NOSYSTEM: "1" },
    }).trim();
  git(bare, "init", "--bare", "-q", "-b", "main");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Dev");
  git(repo, "config", "user.email", "d@example.invalid");
  await writeFile(join(repo, "first"), "base");
  git(repo, "add", "first");
  git(repo, "commit", "-qm", "main");
  git(repo, "switch", "-qc", "parent");
  await writeFile(join(repo, "parent"), "parent");
  git(repo, "add", "parent");
  git(repo, "commit", "-qm", "parent");
  const parent = git(repo, "rev-parse", "HEAD");
  git(repo, "switch", "-qc", "child");
  await writeFile(join(repo, "child"), "child");
  git(repo, "add", "child");
  git(repo, "commit", "-qm", "child");
  const oldHead = git(repo, "rev-parse", "HEAD");
  git(repo, "switch", "-q", "main");
  git(repo, "merge", "--squash", "parent");
  git(repo, "commit", "-qm", "merged parent");
  const main = git(repo, "rev-parse", "HEAD");
  git(repo, "push", "-q", bare, "main", "child");
  git(repo, "switch", "-q", "child");
  git(repo, "remote", "add", "origin", "https://github.com/demo/example.git");
  const ghRef = (ref, sha) => ({ ref, sha, repo: { full_name: "demo/example" } });
  const pulls = [
    {
      number: 1,
      title: "Foundation",
      state: "closed",
      merged_at: "2026-12-01",
      head: ghRef("parent", parent),
      base: ghRef("main", main),
    },
    {
      number: 2,
      title: "Next feature",
      state: "open",
      merged_at: null,
      head: ghRef("child", oldHead),
      base: ghRef("parent", parent),
    },
  ];
  await writeFile(join(host.root, "fixture-pulls.json"), JSON.stringify(pulls));
  const { id: project } = await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", org: "personal", path: repo },
  });
  await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: project, title: "Review stack" },
  });
  const bundle = pullConnector("demo/example");
  const item = await host.invoke("artifact_library", {
    request: {
      op: "create",
      bundle,
      context: { organization: "personal", project },
      requestId: crypto.randomUUID(),
    },
  });
  const account = crypto.randomUUID();
  await host.invoke("write_profile_section", {
    section: "organizations",
    value: bindConnector(
      saveAccount(emptyDirectory(), {
        id: account,
        owner: "personal",
        scope: ["personal"],
        label: "GitHub",
        service: "github",
      }),
      { organization: "personal", connectorId: item.id, origin: "https://api.github.com" },
      "github",
      account,
    ),
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Workspace");
  await view.click("stack-project");
  await view.click("Review stack");
  await view.click("Code and worktree");
  await view.click("Git actions");
  await view.click("Pull request stack");
  await view.click("Load pull requests");
  await view.find(
    () =>
      view.doc.body.textContent.includes("Foundation") &&
      view.doc.body.textContent.includes("Next feature"),
    "stack cards",
  );
  await view.click("Review restack");
  await view.click("Apply restack");
  await view.button("Review publish");
  assert.equal(git(bare, "rev-parse", "refs/heads/child"), oldHead);
  await view.click("Review publish");
  await view.click("Apply push");
  await view.button("Review base change");
  const head = git(repo, "rev-parse", "HEAD");
  assert.notEqual(head, oldHead);
  assert.equal(git(bare, "rev-parse", "refs/heads/child"), head);
  await view.click("Review base change");
  await view.click("Update pull request base");
  await view.find(
    () => view.doc.body.textContent.includes("Pull request base updated"),
    "reviewed update",
  );
  const stored = JSON.parse(await readFile(join(host.root, "fixture-pulls.json"), "utf8"));
  assert.equal(stored[1].base.ref, "main");
  const calls = (await readFile(join(host.root, "fixture-connector-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((v) => JSON.parse(v));
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET", "GET", "PATCH"],
  );
  assert.ok(calls.every((c) => c.account === account));
});
