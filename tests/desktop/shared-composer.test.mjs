import test from "node:test";
import { botApp, helpers, screen } from "./bot-helpers.mjs";
import { composerScenario } from "./composer-scenario.mjs";
import { conversationApp, dom, projectWith, runs } from "./conversation-helpers.mjs";

async function exercise(app, box) {
  await composerScenario(app.view, box, async () => (await runs(app)).map((run) => run.text));
}

test("Today shares the composer keyboard and submission contract", async (t) => {
  const app = await conversationApp(t);
  const box = await app.view.find(
    () => app.view.doc.querySelector(".today-composer textarea:enabled"),
    "Today composer",
  );
  await exercise(app, box);
});

test("a project shares the composer keyboard and submission contract", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const ui = dom(await app.restart());
  await ui.openProjects();
  await ui.click("sample-app");
  await exercise(app, await ui.composer());
});

test("a bot shares the composer keyboard and submission contract", async (t) => {
  const app = await botApp(t);
  await helpers(app).act({ kind: "newBot", org: "personal", name: "Builder" });
  await exercise(app, await screen(app).openBot("Builder"));
});
