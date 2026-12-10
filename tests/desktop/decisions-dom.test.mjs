import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("runner questions survive reopening; deny never dispatches and confirmed choices resume once", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true },
  });
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today:personal", title: "Decide" },
  });
  await host.invoke("write_profile_section", {
    section: "organizations",
    value: {
      organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
      current: "personal",
      accounts: [],
      defaults: [],
    },
  });
  const code = await buildDesktop();
  const open = async () => {
    const view = mountDesktop(code, host);
    t.after(view.close);
    await view.click("Decide");
    return view;
  };
  const a = await open();
  await a.field("Message", "Fixture approval request");
  await a.click("Send");
  await a.button("Deny");
  a.close();
  const b = await open();
  await b.click("Deny");
  await b.find(() => !b.doc.querySelector('[aria-label="Decision required"]'), "denied approval");
  assert.equal(host.calls.filter((c) => c.command === "workspace_drain").length, 0);
  await b.field("Message", "Fixture multiple-choice question");
  await b.click("Send");
  await b.click("Friday");
  await b.find(() => b.doc.body.textContent.includes("Local runner response"), "resumed turn");
  assert.equal(host.calls.filter((c) => c.command === "workspace_drain").length, 1);
  assert.deepEqual(
    await host.invoke("workspace_query", { request: { kind: "pendingDecisions", thread: id } }),
    [],
  );
});
