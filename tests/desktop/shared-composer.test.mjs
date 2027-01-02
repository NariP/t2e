import assert from "node:assert/strict";
import test from "node:test";
import { botApp, helpers, screen } from "./bot-helpers.mjs";
import { composerScenario } from "./composer-scenario.mjs";
import { conversationApp, dom, projectWith, runs, until } from "./conversation-helpers.mjs";

async function exercise(app, box) {
  await composerScenario(app.view, box, async () => (await runs(app)).map((run) => run.text));
}

async function returnToLatest({ doc }, transcript, dock) {
  await until(() => doc.body.textContent.includes("Local runner response"), "the reply");
  const scroller = doc.querySelector(transcript);
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 5000 });
  const latest = () => doc.querySelector(`${dock} button[aria-label="최신 메시지로 이동"]`);
  assert.ok(!latest());
  scroller.scrollTop = 0;
  scroller.dispatchEvent(new doc.defaultView.Event("scroll"));
  (await until(latest, "a button back to the latest message by the composer")).click();
  await until(() => !latest(), "the button leaves");
  assert.equal(scroller.scrollTop, 5000);
}

test("Today shares the composer keyboard and submission contract", async (t) => {
  const app = await conversationApp(t);
  const box = await app.view.find(
    () => app.view.doc.querySelector(".today-composer textarea:enabled"),
    "Today composer",
  );
  await exercise(app, box);
  await returnToLatest(app.view, ".today-scroll", ".today-composer-dock");
});

test("a project shares the composer keyboard and submission contract", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const ui = dom(await app.restart());
  await ui.openProjects();
  await ui.click("sample-app");
  await exercise(app, await ui.composer());
  await returnToLatest(app.view, ".work-transcript", ".work-compose");
});

test("a bot shares the composer keyboard and submission contract", async (t) => {
  const app = await botApp(t);
  await helpers(app).act({ kind: "newBot", org: "personal", name: "Builder" });
  await exercise(app, await screen(app).openBot("Builder"));
});
