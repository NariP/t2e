import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { botApp, helpers, noErrors, screen, until } from "./bot-helpers.mjs";
import { git } from "./dev-tools-helpers.mjs";

test("the plan card shows the branch of each handed step as steps under the branch they merge into", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  const path = join(app.root, "folders", "site-copy");
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "README.md"), "base\n");
  git(path, "init", "-q", "-b", "main");
  git(path, "add", "README.md");
  git(path, "commit", "-qm", "base");
  git(path, "switch", "-qc", "copy-pass");
  await writeFile(join(path, "copy.txt"), "draft\n");
  const site = (await h.act({ kind: "connectProject", org: "personal", path })).id;
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Builder" })).id;
  await h.tools({
    "계획을 세워 줘": [
      {
        action: "bot_plan",
        args: {
          id: bot,
          title: "Site refresh",
          steps: [{ title: "Copy pass" }, { title: "Image pass" }],
        },
      },
    ],
  });
  const box = await s.openBot("Builder");
  await s.say(box, "계획을 세워 줘");
  const plan = () => s.doc().querySelector('[aria-label="Site refresh 진척"]');
  await until(() => plan()?.textContent.includes("0/2 끝남"), "plan card");
  assert.equal(plan().querySelector('[aria-label="브랜치 계단"]'), null);
  const [saved] = (await h.ask({ kind: "bots" })).find((b) => b.id === bot).plans;
  const run = (requestId, prompt, stepId) => ({
    action: "bot_run",
    args: { projectId: site, prompt, requestId, planId: saved.id, stepId },
  });
  await h.tools({
    "첫 단계를 맡겨 줘": [run("copy-pass", "Copy pass work", "s1")],
    "둘째 단계를 맡겨 줘": [run("image-pass", "Image pass work", "s2")],
  });
  const tasks = () => h.ask({ kind: "botTasks", id: bot, org: "personal", project: site });
  const stairs = () => plan()?.querySelector('[aria-label="브랜치 계단"]');
  const lines = () =>
    [...(stairs()?.querySelectorAll(".plan-branch-name") ?? [])].map((el) =>
      el.textContent.replace(/\s+/g, " ").trim(),
    );
  await s.say(box, "첫 단계를 맡겨 줘");
  await until(async () => (await tasks()).length === 1, "first step handed");
  await until(() => lines().length === 2, "branch of the first step");
  const [first] = await tasks();
  const firstBranch = `bot/${first.id.slice(0, 8)}`;
  assert.deepEqual(lines(), ["site-copy · main", `└ ${firstBranch}`]);
  const firstTree = (await app.backend.invoke("session_git", { ids: [first.id] }))[first.id];
  assert.equal(firstTree.branch, firstBranch);
  assert.ok(firstTree.worktree);
  assert.equal(git(firstTree.worktree, "status", "--porcelain"), "");
  await writeFile(join(firstTree.worktree, "copy.txt"), "isolated draft\n");

  await s.say(box, "둘째 단계를 맡겨 줘");
  await until(async () => (await tasks()).length === 2, "second step handed");
  const second = (await tasks()).find((x) => x.name === "Image pass work");
  const where = (await app.backend.invoke("session_git", { ids: [second.id] }))[second.id];
  assert.equal(where.branch, `bot/${second.id.slice(0, 8)}`);
  assert.ok(where.worktree);
  assert.notEqual(where.worktree, firstTree.worktree);
  const tree = await app.backend.invoke("project_git", {
    thread: second.id,
    action: "isolate",
    path: null,
  });
  assert.deepEqual(tree, { active: true, path: where.worktree });
  git(where.worktree, "switch", "-qc", "image-pass");
  assert.deepEqual(noErrors(app), []);
  await app.restart();
  await s.openBot("Builder");
  await until(() => lines().length === 3, "both branches");
  assert.deepEqual(lines(), ["site-copy · main", `└ ${firstBranch} · 변경 1`, "└ image-pass"]);
  const steps = [...plan().querySelectorAll(".plan-step")].map((el) => el.textContent);
  assert.match(steps[0], new RegExp(`Copy pass.*${firstBranch}.*main`));
  assert.match(steps[1], /Image pass.*image-pass.*main/);
  assert.equal(git(path, "branch", "--show-current"), "copy-pass");
  assert.equal(git(path, "status", "--porcelain"), "?? copy.txt");
  assert.equal(await readFile(join(path, "copy.txt"), "utf8"), "draft\n");
  assert.deepEqual(
    noErrors(app).filter(([, message]) => message !== "Fixture host is closing"),
    [],
  );
});
