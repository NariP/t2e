import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { cleanup, makeWorkspaceHost } from "../desktop/fixture-host.mjs";

test("daily review reads actual saved requests, announces suggestions in briefing text and opens only the explicitly chosen card as a filled routine", async (t) => {
  const host = await makeWorkspaceHost(t);
  const organization = "personal";
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today:personal", title: "Weekly review" },
  });
  const year = 2026;
  const month = 11;
  const now = (day, hour) => new Date(year, month, day, hour).getTime() / 1000;
  const sql = new DatabaseSync(join(host.root, "workspace.sqlite3"));
  cleanup(t, () => sql.close());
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
          "UPDATE proposal_activity SET at=? WHERE message_id=(SELECT max(message_id) FROM proposal_activity)",
        )
        .run(now(day, hour));
    }
  }
  await host.invoke("fixture_proposal_scan", { at: now(4, 5) });
  const today = (action) => host.invoke("today_control", { organization, action });
  await host.invoke("today_dialogue", {
    request: {
      thread: id,
      organization,
      request: randomUUID(),
      language: "en",
      kind: "briefing",
      text: "/briefing",
    },
    options: { runner: "codex", model: "", effort: null },
  });
  const messages = await host.invoke("workspace_query", { request: { kind: "messages", id } });
  const briefing = messages.find(
    (m) => m.role === "assistant" && m.text.includes("open suggestion #"),
  );
  assert.ok(briefing);
  assert.match(briefing.text, /summarize weekly sales figures/);
  assert.match(briefing.text, /compare open invoice entries/);
  assert.equal(await today({ kind: "selectedSuggestion", thread: id }), null);
  const number = briefing.text.match(/open suggestion #(\d+)/)[1];
  await today({ kind: "selectSuggestion", thread: id, selector: `#${number}` });
  const card = await today({ kind: "selectedSuggestion", thread: id });
  assert.equal(String(card.id), number);
  assert.equal(card.state, "pending");
  assert.equal(
    sql.prepare("SELECT count(*) n FROM saved_requests WHERE org='personal'").get().n,
    0,
  );
  const saved = await today({
    kind: "decideSuggestion",
    thread: id,
    id: card.id,
    decision: "save",
    runner: "codex",
  });
  assert.equal(saved.state, "saved");
  assert.equal(saved.kind, "routine");
  assert.equal(saved.open, "routines");
  assert.equal(saved.prompt, card.title);
  assert.equal(sql.prepare("SELECT count(*) n FROM routines").get().n, 0);
  assert.equal((await today({ kind: "drafts" })).length, 0);
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 6);
});
