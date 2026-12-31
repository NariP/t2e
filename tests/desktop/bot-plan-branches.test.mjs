import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { botApp, helpers, noErrors, screen, until } from "./bot-helpers.mjs";
import { git } from "./dev-tools-helpers.mjs";

test("the task popover groups assigned plan steps while keeping their branches separate", async (t) => {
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
  assert.ok(!s.doc().querySelector(".plan-card"));
  const saved = await until(
    async () => (await h.ask({ kind: "bots" })).find((b) => b.id === bot)?.plans?.[0],
    "saved plan",
  );
  const run = (requestId, prompt, stepId) => ({
    action: "bot_run",
    args: {
      projectId: site,
      prompt,
      requestId,
      planId: saved.id,
      stepId,
      changes: ["."],
      feature: { new: { title: prompt, kind: "feat", name: requestId } },
    },
  });
  await h.tools({
    "첫 단계를 맡겨 줘": [run("copy-pass", "Copy pass work", "s1")],
    "둘째 단계를 맡겨 줘": [run("image-pass", "Image pass work", "s2")],
  });
  const tasks = () => h.ask({ kind: "botTasks", id: bot, org: "personal", project: site });
  const panel = () => s.doc().querySelector(".bot-tasks-popover");
  const trigger = () =>
    s.doc().querySelector(".bot-tasks-bar button[aria-label^='task']") ??
    s.doc().querySelector(".bot-tasks-bar button");

  const lines = () =>
    [...(panel()?.querySelectorAll(".task-line-branch") ?? [])].map((el) =>
      el.textContent.split(" · ")[0].trim(),
    );
  await s.say(box, "첫 단계를 맡겨 줘");
  await until(async () => (await tasks()).length === 1, "first step handed");
  await until(() => trigger(), "task bar");
  trigger().click();
  await until(
    async () => (await h.index()).sessions.some((x) => x.featureBranch === "feat/copy-pass"),
    "feature branch in the workspace",
  );
  await until(() => lines().includes("feat/copy-pass"), "copy branch");
  assert.match(panel().textContent, /Site refresh/u);
  assert.equal(panel().querySelectorAll(".bot-tasklist-section").length, 1);
  const [first] = await tasks();
  const firstTree = (await app.backend.invoke("session_git", { ids: [first.id] }))[first.id];
  assert.equal(firstTree.branch, "feat/copy-pass");
  assert.ok(firstTree.worktree);
  assert.equal(git(firstTree.worktree, "status", "--porcelain"), "");
  await s.say(box, "둘째 단계를 맡겨 줘");
  await until(async () => (await tasks()).length === 2, "second task");
  if (!panel()) trigger().click();
  await until(() => lines().includes("feat/image-pass"), "image branch");
  assert.deepEqual(lines().sort(), ["feat/copy-pass", "feat/image-pass"]);
  assert.equal(panel().querySelectorAll(".bot-tasklist-section").length, 1);
  assert.equal(git(path, "branch", "--show-current"), "copy-pass");
  assert.equal(await readFile(join(path, "copy.txt"), "utf8"), "draft\n");
  noErrors(app);
});
