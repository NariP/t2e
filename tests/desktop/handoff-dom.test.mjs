import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("forward the latest response or ask a named conversation, see the result at origin and never send to a different organization", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true },
  });
  const act = (request) => host.invoke("workspace_mutate", { request });
  const topic = async (space, title) => (await act({ kind: "newThread", space, title })).id;
  const bot = (await act({ kind: "newBot", org: "personal", name: "Product" })).id;
  const from = await topic(bot, "Planning");
  const to = await topic(bot, "Review");
  const other = await topic("today:elsewhere", "Private work");
  await act({ kind: "localExchange", id: from, text: "Background", answer: "Latest plan B" });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Bots");
  await view.click("Product");
  await view.click("Planning");
  await view.click("Send to conversation");
  await view.find(
    () => view.doc.querySelector(`[aria-label="Conversation delivery"] option[value="${to}"]`),
    "recipient conversation",
  );
  assert.equal(
    view.doc.querySelector(`[aria-label="Conversation delivery"] option[value="${other}"]`),
    null,
  );
  await view.field("Recipient conversation", to);
  await view.field("Instruction or question", "Review this plan");
  await view.click("Forward latest reply");
  await view.find(() => view.doc.body.textContent.includes("Delivered"), "delivery receipt");
  const messages = (id) => host.invoke("workspace_query", { request: { kind: "messages", id } });
  assert.ok((await messages(to))[0].text.includes("Latest plan B"));
  assert.ok((await messages(to))[0].text.includes("Review this plan"));
  await view.field("Message", "저 대화에 물어봐");
  await view.click("Send");
  await view.field("Recipient conversation", to);
  await view.field("Instruction or question", "What is blocking the release?");
  await view.click("Ask conversation");
  await view.find(
    () => view.doc.body.textContent.includes("Local runner response"),
    "answer returned to source",
  );
  assert.equal((await messages(other)).length, 0);
  const forbidden = act({
    kind: "relayMessage",
    source: from,
    target: other,
    action: "ask",
    instruction: "secret",
    request: "cross-org",
    options: { runner: "codex", model: "", effort: null },
  });
  await assert.rejects(forbidden);
});
