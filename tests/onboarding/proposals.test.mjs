import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

test("daily review reads actual saved requests, announces suggestions in briefing text and saves only the explicitly chosen card as a draft", async (t) => {
  const host = await makeWorkspaceHost(t);
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today:personal", title: "Weekly review" },
  });
  const year = 2026;
  const month = 11;
  const now = (day, hour) => new Date(year, month, day, hour).getTime() / 1000;
  const sql = new DatabaseSync(join(host.root, "workspace.sqlite3"));
  t.after(() => sql.close());
  for (let day = 1; day <= 3; day++) {
    for (const [text, hour] of [
      ["summarize weekly sales figures", 9],
      ["compare open invoice entries", 11],
    ]) {
      await host.invoke("workspace_run", {
        request: { id, request: randomUUID(), text },
        options: { runner: "codex", model: "", effort: null },
      });
      sql
        .prepare(
          "UPDATE proposal_activity SET at=? WHERE message=(SELECT max(message) FROM proposal_activity)",
        )
        .run(now(day, hour));
    }
  }
  await host.invoke("fixture_proposal_scan", { at: now(4, 5) });
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", stage: "complete", chrome: {} },
  });
  const ui = mountDesktop(await buildDesktop(), host, { path: "/#workspace" });
  t.after(ui.close);
  await ui.find(
    () => ui.doc.querySelector('main select option[value="personal"]'),
    "organization loaded",
  );
  await ui.field("Organization", "personal");
  await ui.click("Weekly review");
  const say = async (text) => {
    await ui.field("Message", text);
    await ui.click("Send");
  };
  await say("/briefing");
  const briefing = await ui.find(
    () =>
      [...ui.doc.querySelectorAll("article")].find((e) =>
        e.textContent.includes("open suggestion #"),
      ),
    "text briefing",
  );
  assert.match(briefing.textContent, /summarize weekly sales figures/);
  assert.match(briefing.textContent, /compare open invoice entries/);
  const card = '[aria-label="Selected suggestion"]';
  assert.equal(ui.doc.querySelectorAll(card).length, 0);
  const number = briefing.textContent.match(/open suggestion #(\d+)/)[1];
  await say(`open suggestion #${number}`);
  await ui.button("Save as request draft");
  assert.equal(ui.doc.querySelectorAll(card).length, 1);
  await ui.click("Save as request draft");
  await ui.find(() => ui.doc.body.textContent.includes("Saved to request drafts."), "saved draft");
  assert.equal(
    sql.prepare("SELECT count(*) n FROM saved_requests WHERE org='personal'").get().n,
    1,
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 6);
});
