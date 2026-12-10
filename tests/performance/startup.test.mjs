import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";
test("starting a populated profile and browsing 40 conversations loads zero message bodies until one is opened", async (t) => {
  const backend = await makeWorkspaceHost(t);
  await backend.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true, chrome: {} },
  });
  const space = await backend.invoke("workspace_mutate", {
    request: { kind: "newBot", org: "personal", name: "Summary bot" },
  });
  const db = new DatabaseSync(join(backend.root, "workspace.sqlite3"));
  try {
    db.exec("BEGIN");
    const thread = db.prepare("INSERT INTO threads(id,space,title) VALUES(?,?,?)");
    const msg = db.prepare("INSERT INTO messages(thread,role,body) VALUES(?,'user',?)");
    for (let i = 0; i < 40; i++) {
      const id = i.toString(16).padStart(32, "0");
      thread.run(id, space.id, `Test conversation ${i}`);
      for (let j = 0; j < 50; j++) msg.run(id, `only in thread ${i} at ${j} ${"x".repeat(900)}`);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  const transferred = [];
  const view = mountDesktop(await buildDesktop(), {
    invoke: async (command, args) => {
      const value = await backend.invoke(command, args);
      if (command === "workspace_query") transferred.push({ request: args.request, data: value });
      return value;
    },
  });
  t.after(view.close);
  await view.click("Workspace");
  await view.click("Summary bot");
  await view.button("Test conversation 39");
  const bodies = () =>
    transferred.filter((r) => r.request.kind === "messages" || r.request.kind === "messageFeed");
  assert.equal(bodies().length, 0);
  assert.ok(!JSON.stringify(transferred).includes("only in thread"));
  const list = transferred.find((r) => r.request.kind === "threads" && r.data.rows?.length === 40)
    .data.rows;
  assert.ok(Buffer.byteLength(JSON.stringify(list)) / list.length < 9000);
  await view.click("Today");
  await view.click("Summary bot");
  await view.button("Test conversation 39");
  await view.find(
    () =>
      transferred.some(
        (r) =>
          r.request.kind === "threads" &&
          r.data.revision &&
          !r.data.rows &&
          Buffer.byteLength(JSON.stringify(r.data)) < 200,
      ),
    "unchanged list delivered as a conditional receipt",
  );
  await view.click("Test conversation 13");
  await view.find(
    () => view.doc.body.textContent.includes("only in thread 13"),
    "explicitly opened body",
  );
  assert.equal(new Set(bodies().map((r) => r.request.id)).size, 1);
  await view.field("Message", "Remember this run config");
  await view.click("Send");
  await view.find(
    () => view.doc.body.textContent.includes("Local runner response"),
    "completed run",
  );
  const details = await view.find(
    () =>
      [...view.doc.querySelectorAll("details")].find(
        (d) => d.querySelector("summary")?.textContent === "Latest run settings",
      ),
    "latest settings",
  );
  details.open = true;
  details.dispatchEvent(new view.doc.defaultView.Event("toggle"));
  await view.find(
    () => details.textContent.includes("codex"),
    "effective runner from latest submission",
  );
});
