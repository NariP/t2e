import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

const dateKey = (value = new Date()) =>
  `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;

test("saved ideas and rescheduled reminders reach the originating project conversation exactly once", async (t) => {
  const host = await makeWorkspaceHost(t);
  const org = "personal";
  const mutate = (request) => host.invoke("workspace_mutate", { request });
  const query = (request) => host.invoke("workspace_query", { request });
  const path = join(host.root, "Ship notes");
  await mkdir(path);
  const { id: project } = await mutate({ kind: "connectProject", path, org });
  const { id: thread } = await mutate({ kind: "newThread", space: project, title: "Schedule" });
  await host.invoke("workspace_run", {
    request: { id: thread, request: crypto.randomUUID(), text: "Use the morning draft" },
    options: { runner: "codex", model: "", effort: null },
  });
  const messages = () => query({ kind: "messages", id: thread });
  const original = (await messages()).find((m) => m.role === "user");
  assert.equal(original.text, "Use the morning draft");
  const day = dateKey();
  const entries = () => query({ kind: "entries", org, project, tag: "", start: day, end: day });
  const entry = {
    id: null,
    org,
    project,
    kind: "memo",
    day,
    tag: "",
    title: original.text,
    body: original.text,
    source: original.id,
    remindAt: null,
  };
  await mutate({ kind: "saveEntry", entry });
  const [memo] = await entries();
  assert.equal(memo.kind, "memo");
  assert.equal(memo.source, original.id);
  assert.equal(memo.sourceThread, thread);
  await mutate({ kind: "saveEntry", entry: { ...entry, id: memo.id, kind: "idea" } });
  assert.deepEqual(
    (await entries()).map((row) => row.kind),
    ["idea"],
  );
  const date = new Date();
  date.setSeconds(0, 0);
  date.setHours(date.getHours() + 2);
  const reminder = {
    ...entry,
    id: memo.id,
    kind: "reminder",
    title: "Review the morning draft",
    remindAt: Math.floor(date.valueOf() / 1000),
  };
  await mutate({ kind: "saveEntry", entry: reminder });
  assert.equal((await entries())[0].remindAt, reminder.remindAt);
  date.setHours(date.getHours() + 1);
  const due = Math.floor(date.valueOf() / 1000);
  await mutate({ kind: "saveEntry", entry: { ...reminder, remindAt: due } });
  const [scheduled] = await entries();
  assert.equal(scheduled.kind, "reminder");
  assert.equal(scheduled.remindAt, due);
  assert.equal(scheduled.deliveredAt, null);
  const tick = (now) => host.invoke("journal_fixture_tick", { now });
  const delivered = async () =>
    (await messages()).filter((m) => m.text.includes("⏰ Review the morning draft")).length;
  await tick(reminder.remindAt);
  await tick(due - 1);
  assert.equal(await delivered(), 0);
  await tick(due);
  assert.equal(await delivered(), 1);
  await tick(due + 300);
  assert.equal(await delivered(), 1);
  const rows = await entries();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].deliveredAt, due);
  assert.equal(rows[0].sourceThread, thread);
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 1);
});
