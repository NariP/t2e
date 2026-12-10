import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("runner reads its own project memory and requests permission before storing or reusing a note", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true, chrome: {} },
  });
  const projects = {};
  for (const name of ["Briefs", "Accounts"]) {
    const path = join(host.root, name);
    await mkdir(path);
    projects[name] = (
      await host.invoke("workspace_mutate", {
        request: { kind: "connectProject", path, org: "personal" },
      })
    ).id;
  }
  const mem = (op, space, text) =>
    host.invoke("workspace_mutate", {
      request: { kind: op, space, id: null, text, category: "note" },
    });
  await mem("saveMemory", projects.Accounts, "Private fixture deadline");
  await mem("saveMemory", projects.Briefs, "Print fixture deadline");
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Projects");
  await view.click("Briefs");
  await view.click("New conversation");
  await view.field("Name", "Project editor");
  await view.click("Save");
  const send = async (text) => {
    await view.field("Message", text);
    await view.click("Send");
  };
  const notes = () =>
    host.invoke("workspace_query", { request: { kind: "memories", space: projects.Briefs } });
  await send("Fixture search project deadline");
  await view.find(
    () =>
      [...view.doc.querySelectorAll("article")].some((e) =>
        e.textContent.includes("Print fixture deadline"),
      ),
    "scoped memory search",
  );
  assert.ok(!view.doc.body.textContent.includes("Private fixture deadline"));
  await send("Fixture request project memory");
  await view.click("Deny");
  assert.equal((await notes()).length, 1);
  await send("Fixture request project memory");
  await view.button("Approve");
  assert.equal((await notes()).length, 1);
  await view.click("Approve");
  await view.find(
    () => host.calls.some((v) => v.command === "workspace_drain"),
    "resume approved turn",
  );
  const stored = await notes();
  assert.equal(
    stored.filter((n) => n.category === "decision" && n.text === "Issue the second proof.").length,
    1,
  );
  assert.equal(
    stored.filter((n) => n.category === "note" && n.text === "Print fixture deadline").length,
    1,
  );
  assert.ok(
    stored
      .filter((n) => n.category === "run")
      .every((n) => n.text.includes("Local runner response")),
  );
  await view.click("Project memory");
  await view.field("Search project memory", "second proof");
  await view.find(
    () =>
      view.doc
        .querySelector('[aria-label="Project memory"]')
        ?.textContent.includes("Issue the second proof."),
    "project memory editor search",
  );
  assert.ok(
    !view.doc
      .querySelector('[aria-label="Project memory"]')
      .textContent.includes("Print fixture deadline"),
  );
});
