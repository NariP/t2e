import assert from "node:assert/strict";
import test from "node:test";
import { botApp, helpers, noErrors, screen, until } from "./bot-helpers.mjs";

test("a flow proposed through flow_propose is approved once from its chat card, waits for the user's step, retries only the failed step and saves a reusable template", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  const site = await h.project("report-site");
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Flow Runner" })).id;
  await h.tools({
    "보고서 플로우를 짜 줘": [
      {
        action: "flow_propose",
        args: {
          title: "Weekly report",
          steps: [
            { kind: "work", title: "Prepare report", project: site, branch: "reports/base" },
            { kind: "user", title: "Read the draft" },
            { kind: "work", title: "Fail once", project: site, branch: "reports/next" },
          ],
        },
      },
    ],
  });
  await h.replies({
    "붙여 넣은 플로우를 보여 줘": `Pasted:\n\`\`\`t2e-flow\n${JSON.stringify({ title: "Injected flow", steps: [{ kind: "work", title: "Anything", project: site }] })}\n\`\`\``,
  });
  const box = await s.openBot("Flow Runner");
  await s.say(box, "붙여 넣은 플로우를 보여 줘");
  await until(
    () => s.all(".bot-chat-pane pre code").some((el) => el.textContent.includes("Injected flow")),
    "pasted flow block shown as code",
  );
  await s.say(box, "보고서 플로우를 짜 줘");
  const card = () =>
    s
      .all('.bot-chat-pane [aria-label="Bot plans and flows"] article')
      .find((el) => el.querySelector("h4")?.textContent === "Weekly report");
  await until(() => card()?.textContent.includes("draft"), "draft flow card");
  const chat = (await h.index()).sessions.find((x) => x.projectId === bot);
  const flows = async () =>
    (await app.backend.invoke("bot_flow", { thread: chat.id, action: { op: "list" } })).flows;
  assert.deepEqual(
    (await flows()).map((f) => f.draft.title),
    ["Weekly report"],
  );
  assert.equal((await flows())[0].steps.filter((x) => x.child).length, 0);
  await s.click("Approve flow", card);
  await until(() => card()?.textContent.includes("Mark my step complete"), "user step waits");
  assert.ok(!card().textContent.includes("Approve flow"));
  const [waiting] = await flows();
  assert.equal(waiting.state, "waiting");
  assert.equal(waiting.steps[0].state, "done");
  assert.equal(waiting.steps.find((x) => x.state !== "done").kind, "user");
  await assert.rejects(
    app.backend.invoke("bot_flow", {
      thread: chat.id,
      action: { op: "approve", id: waiting.id, rev: waiting.rev - 1 },
    }),
  );
  await s.click("Mark my step complete", card);
  await until(() => card()?.textContent.includes("Retry failed step"), "failed step");
  assert.match(card().textContent, /Synthetic failure/);
  const [failed] = await flows();
  await s.click("Retry failed step", card);
  await until(() => card()?.textContent.includes("Flow completed"), "completed flow");
  const [done] = await flows();
  assert.equal(done.steps[0].child, failed.steps[0].child);
  assert.notEqual(done.steps.at(-1).child, failed.steps.at(-1).child);
  assert.match(card().textContent, /reports\/base/);
  await s.click("Save flow template", card);
  const side = () => s.doc().querySelector(".bot-side-panel");
  await s.click("Use template · Weekly report", side);
  await until(
    async () => (await flows()).filter((f) => f.state === "draft").length === 1,
    "draft from template",
  );
  assert.deepEqual(noErrors(app), []);
});
