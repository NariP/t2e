import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

test("workspace streams the active thread, shows last-request context, and bounds rendered history during scrolling", async (t) => {
  const host = await makeWorkspaceHost(t);
  const act = (request) => host.invoke("workspace_mutate", { request });
  const { id } = await act({ kind: "newThread", space: "today", title: "Long conversation" });
  for (let i = 0; i < 70; i++)
    await act({ kind: "localExchange", id, text: `Question ${i}`, answer: `Answer ${i}` });
  const profile = {
    async invoke(c, args) {
      const result = await host.invoke(c, args);
      if (args?.request?.kind === "messageFeed")
        return { ...result, context: { used: 200, window: 1000, input: 200, cached: 100 } };
      return result;
    },
  };
  const ui = mountDesktop(await buildDesktop(), profile, { events: true, path: "/#workspace" });
  t.after(ui.close);
  await ui.click("Long conversation");
  await ui.find(
    () => ui.doc.body.textContent.includes("Context remaining 80%"),
    "last-request remaining context",
  );
  await ui.find(() => ui.doc.body.textContent.includes("Cache hit rate 50%"), "cache rate");
  await ui.click("Earlier messages");
  await ui.click("Earlier messages");
  await ui.find(
    () => ![...ui.doc.querySelectorAll("button")].some((b) => b.textContent === "Earlier messages"),
    "all pages loaded",
  );
  const list = ui.doc.querySelector('[aria-label="Messages"]');
  assert.ok(list.querySelectorAll("article").length < 40);
  list.scrollTop = 0;
  list.dispatchEvent(new ui.doc.defaultView.Event("scroll"));
  await ui.find(() => list.textContent.includes("Question 0"), "first message");
  list.scrollTop = 999999;
  list.dispatchEvent(new ui.doc.defaultView.Event("scroll"));
  await ui.find(() => list.textContent.includes("Answer 69"), "latest message");
  const event = (thread, text, done = false) =>
    ui.emit("t2e:reply", { thread, request: "fixture-a", reset: false, text, done });
  event("other", "Private other reply");
  event(id, "Partial ");
  await ui.find(() => ui.doc.body.textContent.includes("Partial "), "first streamed words");
  event(id, "answer");
  await ui.find(() => ui.doc.body.textContent.includes("Partial answer"), "second streamed words");
  assert.ok(!ui.doc.body.textContent.includes("Private other reply"));
  event(id, "", true);
  await ui.find(
    () => !ui.doc.body.textContent.includes("Partial answer"),
    "completed live reply cleared",
  );
});
