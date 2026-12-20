import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { conversationApp, dom, projectWith, runs, until } from "./conversation-helpers.mjs";

test("Escape in the composer stops the run, keeps the draft and holds the queued message", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const ui = dom(await app.restart());
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Fixture long run: escape");
  await ui.button("작업 중단");
  await ui.send("Queued next");
  const queued = () => ui.all(".followup-text").some((el) => el.textContent === "Queued next");
  await until(queued, "the next message waits");

  const box = await ui.composer();
  ui.type(box, "draft stays");
  const w = box.ownerDocument.defaultView;
  const pressEscape = (init = {}) =>
    box.dispatchEvent(
      new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init }),
    );
  assert.ok(pressEscape({ isComposing: true }), "Escape while composing Korean is left alone");
  assert.equal(pressEscape(), false, "Escape is handled as a stop");

  await ui.shows("다시 대기시키기");
  await until(
    () => !ui.all("button").some((b) => ui.label(b) === "작업 중단"),
    "the run is no longer active",
  );
  await delay(500);
  assert.equal((await ui.composer()).value, "draft stays");
  assert.ok(queued(), "the held message is still listed");
  assert.ok(!(await runs(app)).some((run) => run.text === "Queued next"), "it was not sent");
});
