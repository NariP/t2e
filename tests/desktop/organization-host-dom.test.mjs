import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { emptyDirectory } from "../../src/features/organizations/policy.ts";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("built settings imports a selected key and applies chosen Git profile before the actual first commit", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "test-repository");
  await mkdir(repo);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: host.root, GIT_CONFIG_NOSYSTEM: "1" },
    }).trim();
  git("init", "-q");
  await writeFile(
    join(host.root, "import.env"),
    "ALPHA_TOKEN='synthetic-secure-test'\nBETA_TOKEN=synthetic-omitted",
  );
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Organizations");
  await view.button("Edit Personal");
  await view.field("Working organization", "personal");
  await view.click("Import .env…");
  const label = () =>
    [...view.doc.querySelectorAll("label")].find((el) => el.textContent.includes("ALPHA_TOKEN"));
  await view.find(label, "key names");
  assert.equal(view.doc.body.textContent.includes("synthetic-secure-test"), false);
  await view.click("Cancel");
  assert.equal(host.calls.filter((c) => c.command === "import_env_credentials").length, 0);
  await view.click("Import .env…");
  (await view.find(label, "key names")).querySelector("input").click();
  await view.click("Import selected keys");
  await view.button("Edit ALPHA_TOKEN");
  await view.find(() => view.doc.body.textContent.includes("Imported 1."), "finished import");
  assert.equal(view.doc.body.textContent.includes("BETA_TOKEN"), false);
  const ciphertext = await readFile(join(host.root, "vault.sqlite"));
  assert.equal(ciphertext.includes(Buffer.from("synthetic-secure-test")), false);
  assert.equal(JSON.stringify(host.calls).includes("synthetic-secure-test"), false);
  for (const [name, email] of [
    ["Team Author", "team@example.invalid"],
    ["Lab Author", "lab@example.invalid"],
  ]) {
    await view.field("Git author name", name);
    await view.field("Git author email", email);
    await view.click("Add Git profile");
    await view.find(
      () => [...view.doc.querySelectorAll("option")].some((o) => o.textContent.includes(email)),
      name,
    );
  }
  const s = await host.invoke("read_profile_section", { section: "organizations" });
  const [first, second] = s.git.profiles;
  await view.field("Default Git author", first.id);
  await view.click("Choose Git repository");
  await view.field("Repository author", second.id);
  await view.click("Apply Git author");
  await view.find(
    () => view.doc.body.textContent.includes("Repository author applied"),
    "applied profile",
  );
  git("commit", "-q", "--allow-empty", "-m", "baseline");
  assert.equal(git("log", "-1", "--format=%an <%ae>"), "Lab Author <lab@example.invalid>");
  await view.field("Repository author", "");
  await view.click("Apply Git author");
  await view.find(
    () => host.calls.filter((x) => x.command === "apply_git_profile").length === 2,
    "default author",
  );
  await view.button("Apply Git author");
  assert.equal(git("config", "--local", "user.email"), "team@example.invalid");
});

test("project conversation displays actual diff and switches between its worktree and the original checkout", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "demo-repository");
  await mkdir(repo);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: host.root, GIT_CONFIG_NOSYSTEM: "1" },
    }).trim();
  git("init", "-q");
  await writeFile(join(repo, "notes.txt"), "initial\n");
  git("add", "notes.txt");
  git("-c", "user.name=Author", "-c", "user.email=dev@example.invalid", "commit", "-qm", "base");
  await writeFile(join(repo, "notes.txt"), "project changes\n");
  const project = await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", path: repo, org: "personal" },
  });
  const thread = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: project.id, title: "Code review" },
  });
  assert.equal(typeof thread.id, "string");
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Workspace");
  await view.click("demo-repository");
  await view.click("Code review");
  await view.click("Code and worktree");
  await view.click("notes.txt");
  await view.find(
    () =>
      [...view.doc.querySelectorAll("pre")].some((e) => e.textContent.includes("+project changes")),
    "actual diff",
  );
  await view.click("Use isolated worktree");
  await view.button("Use project folder");
  assert.equal(
    [...view.doc.querySelectorAll("button")].some((e) => e.textContent === "notes.txt"),
    false,
  );
  await view.click("Use project folder");
  await view.button("notes.txt");
  await view.click("Remove worktree…");
  await view.click("Cancel");
  assert.equal(
    host.calls.filter((c) => c.command === "project_git" && c.args.action === "remove").length,
    0,
  );
  await view.click("Remove worktree…");
  await view.click("Remove clean worktree");
  await view.find(
    () =>
      ![...view.doc.querySelectorAll("button")].some((b) => b.textContent === "Remove worktree…"),
    "removed worktree",
  );
  assert.equal(await readFile(join(repo, "notes.txt"), "utf8"), "project changes\n");
});

test("organization creation and re-color preserve identity; All preselects Personal for new bots and projects", async (t) => {
  const host = await makeWorkspaceHost(t);
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Organizations");
  await view.click("New organization");
  await view.field("Organization name", "Studio");
  await view.click("Create organization");
  await view.button("Edit Studio");
  const previous = (
    await host.invoke("read_profile_section", { section: "organizations" })
  ).organizations.find((o) => o.name === "Studio");
  assert.match(previous.color, /^#[0-9a-f]{6}$/i);
  await view.click("Edit Studio");
  await view.field("Organization name", "North Studio");
  await view.field("Color", "#334455");
  await view.click("Save changes");
  await view.button("Edit North Studio");
  const now = (
    await host.invoke("read_profile_section", { section: "organizations" })
  ).organizations.find((o) => o.name === "North Studio");
  assert.deepEqual(now, { id: previous.id, name: "North Studio", color: "#334455" });
  await view.click("Workspace");
  await view.click("Create bot");
  const owner = () =>
    [...view.doc.querySelectorAll("label")].find(
      (l) => l.firstChild?.textContent.trim() === "Owner",
    )?.control;
  assert.equal((await view.find(owner, "new bot owner")).value, "personal");
  await view.field("Name", "Review bot");
  await view.field("Owner", now.id);
  await view.click("Save");
  await view.button("Review bot");
  const bots = await host.invoke("workspace_query", { request: { kind: "bots" } });
  assert.equal(bots.find((b) => b.name === "Review bot").org, now.id);
  await view.click("Connect folder");
  assert.equal((await view.find(owner, "new project owner")).value, "personal");
  const project = join(host.root, "personal-project");
  await mkdir(project);
  await view.field("Folder path", project);
  await view.click("Save");
  await view.button("personal-project");
  const projects = await host.invoke("workspace_query", { request: { kind: "projects" } });
  assert.equal(projects.find((p) => p.name === "personal-project").org, "personal");
});

test("Git card in project UI cancel preserves history and confirm amends only the reviewed repository", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "card-project");
  await mkdir(repo);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: host.root, GIT_CONFIG_NOSYSTEM: "1" },
    }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Dev");
  git("config", "user.email", "d@example.invalid");
  await writeFile(join(repo, "notes.txt"), "fixture");
  git("add", ".");
  git("commit", "-qm", "baseline");
  const project = await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", org: "personal", path: repo },
  });
  await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: project.id, title: "Repository" },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Workspace");
  await view.click("card-project");
  await view.click("Repository");
  await view.click("Code and worktree");
  await view.click("Git actions");
  await view.field("Commit message", "reviewed amend");
  await view.click("Review amend");
  await view.button("Apply amend");
  await view.click("Cancel Git action");
  assert.equal(git("log", "-1", "--format=%s"), "baseline");
  await view.click("Review amend");
  await view.click("Apply amend");
  await view.find(
    () => view.doc.body.textContent.includes("Completed amend"),
    "native Git receipt",
  );
  assert.equal(git("log", "-1", "--format=%s"), "reviewed amend");
});

test("password CSV import saves only a checked account and preserves its type, organization and archive state", async (t) => {
  const host = await makeWorkspaceHost(t);
  const code = await buildDesktop();
  await writeFile(
    join(host.root, "import.csv"),
    "name,url,username,password\nMail,https://mail.example.test,alice,synthetic-private-csv\nMail,https://mail.example.test,bob,synthetic-omitted-csv\n",
  );
  const view = mountDesktop(code, host);
  t.after(() => view.close());
  await view.click("Organizations");
  await view.button("Edit Personal");
  await view.field("Working organization", "personal");
  await view.click("Import password CSV…");
  const row = () =>
    [...view.doc.querySelectorAll("label")].find((l) =>
      l.textContent.includes("mail.example.test · alice"),
    );
  (await view.find(row, "site and username")).querySelector("input").click();
  assert.equal(view.doc.body.textContent.includes("synthetic-private-csv"), false);
  await view.click("Import selected accounts");
  await view.button("Edit mail.example.test · alice");
  let dir = await host.invoke("read_profile_section", { section: "organizations" });
  assert.equal(dir.accounts.length, 1);
  assert.equal(dir.accounts[0].kind, "password");
  assert.deepEqual(dir.accounts[0].scope, ["personal"]);
  assert.equal(
    (await readFile(join(host.root, "vault.sqlite"))).includes(
      Buffer.from("synthetic-private-csv"),
    ),
    false,
  );
  assert.equal(JSON.stringify(host.calls).includes("synthetic-private-csv"), false);
  await view.click("Archive");
  await view.find(
    () => !view.doc.body.textContent.includes("mail.example.test · alice"),
    "archive account",
  );
  (
    await view.find(
      () =>
        [...view.doc.querySelectorAll("label")].find(
          (el) => el.textContent.trim() === "Archived accounts",
        ),
      "archived filter",
    )
  )
    .querySelector("input")
    .click();
  await view.click("Restore");
  await view.find(
    () =>
      ![...view.doc.querySelectorAll("button")].some(
        (button) => button.textContent.trim() === "Restore",
      ),
    "restored account left the archive",
  );
  dir = await host.invoke("read_profile_section", { section: "organizations" });
  assert.equal(dir.accounts[0].archived, false);
});

test("Organizations transfers a selected account from an owned profile and locks or unlocks durable key use", async (t) => {
  const old = await makeWorkspaceHost(t);
  const host = await makeWorkspaceHost(t);
  const id = crypto.randomUUID();
  const value = "synthetic-transfer-fixture";
  await old.invoke("store_key", { id, value });
  await old.invoke("write_profile_section", {
    section: "organizations",
    value: { accounts: [{ id, kind: "api-key", label: "Transfer sample", service: "demo" }] },
  });
  const { cp } = await import("node:fs/promises");
  await cp(old.root, join(host.root, "transfer-source"), { recursive: true });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Organizations");
  await view.button("Edit Personal");
  await view.field("Working organization", "personal");
  await view.click("Local vault");
  await view.click("Initialize vault");
  await view.button("Lock vault");
  await view.click("Transfer from a T2E profile…");
  const row = await view.find(
    () =>
      [...view.doc.querySelectorAll("label")].find((el) =>
        el.textContent.includes("Transfer sample"),
      ),
    "selected source metadata",
  );
  row.querySelector("input").click();
  await view.click("Import selected accounts");
  await view.button("Edit Transfer sample");
  assert.equal(view.doc.body.textContent.includes(value), false);
  await view.click("Lock vault");
  await view.button("Unlock vault");
  const trial = crypto.randomUUID();
  await assert.rejects(host.invoke("store_key", { id: trial, value: "synthetic-blocked" }));
  await view.click("Unlock vault");
  await view.button("Lock vault");
  await host.invoke("store_key", { id: trial, value: "synthetic-accepted" });
});

test("Settings persist run-history retention, bot motion and both actual mutual review stages", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "review-order");
  await mkdir(repo);
  execFileSync("/usr/bin/git", ["init", "-q", repo], {
    env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  await writeFile(join(repo, "review.txt"), "selected local patch");
  const p = await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", path: repo, org: "personal" },
  });
  const thread = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: p.id, title: "Cross check" },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Settings");
  const box = await view.find(
    () => [...view.doc.querySelectorAll("label")].find((l) => l.textContent === "Animate bots"),
    "bot settings",
  );
  box.querySelector("input").click();
  await view.find(
    () => view.doc.documentElement.dataset.botMotion === "false",
    "global animation change",
  );
  const days = await view.find(
    () =>
      [...view.doc.querySelectorAll("label")]
        .find((l) => l.textContent.includes("Keep automatic run records"))
        ?.querySelector("input"),
    "run history input",
  );
  days.focus();
  await view.field("Keep automatic run records", "90");
  days.blur();
  await view.find(
    () =>
      host.calls.some(
        (c) => c.command === "write_profile_section" && c.args.value?.runHistoryDays === 90,
      ),
    "retention saved",
  );
  await view.field("First mutual reviewer", "codex");
  await view.find(
    () =>
      host.calls.some(
        (c) => c.command === "write_profile_section" && c.args.value?.firstReviewer === "codex",
      ),
    "review order",
  );
  await view.click("Workspace");
  await view.click("review-order");
  await view.click("Cross check");
  await view.field("Message", "/review");
  await view.click("Send");
  (
    await view.find(
      () =>
        [...view.doc.querySelectorAll("label")].find((l) => l.textContent.includes("review.txt")),
      "changed path",
    )
  )
    .querySelector("input")
    .click();
  await view.click("Start read-only reviews");
  await view.find(() => view.doc.body.textContent.includes("Claude finding"), "review completion");
  const log = (await readFile(join(host.root, "review-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.deepEqual(
    log.map((l) => l.runner),
    ["codex", "claude"],
  );
  assert.ok(log[1].prompt.includes("Codex"));
  const prefs = await host.invoke("read_profile_section", { section: "preferences" });
  assert.equal(prefs.runHistoryDays, 90);
  assert.equal(prefs.botMotion, false);
  await view.click("Settings");
  await view.click("Desktop Pet settings");
  await view.find(() => view.doc.body.textContent.includes("Install the pet"), "pet install route");
  await view.click("Settings");
  await view.click("Remote device settings");
  await view.find(
    () => view.doc.querySelector('button[aria-current="page"]')?.textContent === "Remote devices",
    "remote device settings",
  );
  assert.equal(typeof thread.id, "string");
});

test("project GitHub CLI chooses its repository profile before the organization default and rejects a changed origin", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "routed-project");
  await mkdir(repo);
  const git = (...args) =>
    execFileSync("/usr/bin/git", ["-C", repo, ...args], {
      env: { PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    });
  git("init", "-q");
  git("remote", "add", "origin", "https://github.com/fixture/routed-project.git");
  const dir = emptyDirectory();
  const defs = [
    ["Work", "synthetic-work"],
    ["Repo", "synthetic-repo"],
  ].map(([name, value]) => ({
    id: crypto.randomUUID(),
    name,
    value,
    profile: crypto.randomUUID(),
  }));
  dir.accounts = defs.map((d) => ({
    id: d.id,
    owner: "personal",
    scope: ["personal"],
    label: d.name,
    service: "https://github.com",
    kind: "api-key",
    archived: false,
  }));
  dir.git = {
    profiles: defs.map((d) => ({
      id: d.profile,
      org: "personal",
      name: d.name,
      email: `${d.name}@example.invalid`,
      account: d.id,
    })),
    bindings: [
      { org: "personal", repository: null, profile: defs[0].profile },
      { org: "personal", repository: await realpath(repo), profile: defs[1].profile },
    ],
  };
  for (const d of defs) await host.invoke("store_key", { id: d.id, value: d.value });
  await host.invoke("write_profile_section", { section: "organizations", value: dir });
  const { id: space } = await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", path: repo, org: "personal" },
  });
  await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space, title: "GitHub account" },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Workspace");
  await view.click("routed-project");
  await view.click("GitHub account");
  await view.click("Code and worktree");
  await view.click("Check GitHub CLI account");
  await view.find(
    () => view.doc.body.textContent.includes("repo-fixture · fixture/routed-project"),
    "repository GitHub identity",
  );
  dir.git.bindings.pop();
  await host.invoke("write_profile_section", { section: "organizations", value: dir });
  await view.click("Check GitHub CLI account");
  await view.find(
    () => view.doc.body.textContent.includes("work-fixture · fixture/routed-project"),
    "organization GitHub fallback",
  );
  git("remote", "set-url", "origin", "https://github.example.invalid/fixture/routed-project.git");
  await view.click("Check GitHub CLI account");
  await view.find(
    () => view.doc.body.textContent.includes("Choose a github.com HTTPS repository."),
    "changed origin denied",
  );
  assert.equal(view.doc.body.textContent.includes("work-fixture"), false);
  assert.equal(view.doc.body.textContent.includes("synthetic-"), false);
});
