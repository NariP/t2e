import assert from "node:assert/strict";
import test from "node:test";
import { botApp, helpers, noErrors, options, screen, until } from "./bot-helpers.mjs";

test("a bot's chat lists the tasks it handed off, a task started from another task sits under its parent, and the open row shows the chain", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  const site = await h.project("site-copy");
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Builder" })).id;
  const run = (requestId, prompt) => ({
    action: "bot_run",
    args: { projectId: site, prompt, requestId },
  });
  await h.tools({
    "두 가지를 맡겨 줘": [
      run("design", "Design the landing page"),
      run("copy", "Write the page copy"),
    ],
  });
  const box = await s.openBot("Builder");
  await s.say(box, "두 가지를 맡겨 줘");
  const tasks = () => h.ask({ kind: "botTasks", id: bot, org: "personal", project: site });
  await until(async () => (await tasks()).length === 2, "two tasks handed off");
  const design = (await tasks()).find((x) => x.name === "Design the landing page");
  const review = await h.act({
    kind: "delegate",
    from: design.id,
    project: site,
    text: "Review the landing design",
    request: "design-review",
  });
  const links = await h.ask({ kind: "relations", id: design.id });
  assert.deepEqual(
    links.map((x) => [x.parentTitle, x.childTitle]).sort(),
    [
      ["Design the landing page", "Review the landing design"],
      [links.find((x) => x.child === design.id).parentTitle, "Design the landing page"],
    ].sort(),
  );

  await s.click("task, 대기 3");
  const list = () => s.doc().querySelector('.bot-tasks-popover section[aria-label="task"]');
  const lines = (root = list()) =>
    (root ? s.all(".task-line", root) : []).map((el) => ({
      el,
      title: el.querySelector(".task-line-text b")?.textContent,
      state: el.querySelector(".task-line-row > :first-child")?.textContent,
      child: Number.parseInt(el.querySelector(".task-line-row").style.paddingLeft || "0", 10) > 0,
    }));
  const shape = (rows) => rows.map((x) => [x.title, x.child]);
  await until(() => lines().length === 3, "three task rows in the bot chat");
  const rows = lines();
  const at = (title) => rows.findIndex((x) => x.title === title);
  assert.deepEqual(
    shape(rows).sort(),
    [
      ["Design the landing page", false],
      ["Review the landing design", true],
      ["Write the page copy", false],
    ].sort(),
  );
  assert.equal(at("Review the landing design"), at("Design the landing page") + 1);
  assert.ok(rows.every((x) => x.state === "대기"));
  assert.match(list().textContent, /대기\s*3/);

  rows[at("Review the landing design")].el.querySelector("button").click();
  await until(
    () =>
      list().querySelector(".task-line-flow")?.textContent ===
      "Design the landing page → Review the landing design",
    "chain from parent to child",
  );

  await s.button("Finder에서 열기", list);
  await s.click("크게 보기", list);
  const panel = () => s.doc().querySelector(".task-panel");
  await until(() => lines(panel()).length === 3, "task panel rows");
  assert.deepEqual(shape(lines(panel())), shape(rows));

  await s.click("task, 대기 3");
  await app.backend.invoke("workspace_run", {
    request: { id: review.id, request: "design-review", text: "Review the landing design" },
    options,
  });
  await until(
    () =>
      lines().filter((x) => x.state === "대기").length === 2 && /대기\s*2/.test(list().textContent),
    "finished child leaves the open rows",
  );
  const parent = lines().find((x) => x.title === "Design the landing page");
  parent.el.querySelector("button").click();
  await until(
    () =>
      list().querySelector(".task-line-flow")?.textContent ===
      "Design the landing page → Review the landing design ✓",
    "parent row shows the finished child",
  );
  const reported = await h.feed(design.id);
  assert.ok(
    reported.some((m) => m.text.includes("Local runner response")),
    "the child's result is reported to its parent conversation",
  );
  assert.deepEqual(noErrors(app), []);
});
