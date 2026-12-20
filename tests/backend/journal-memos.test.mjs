import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

const dateKey = (value = new Date()) =>
  `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;

test("a saved memo keeps its original message link after an edit", async (t) => {
  const host = await makeWorkspaceHost(t);
  const org = "personal";
  const mutate = (request) => host.invoke("workspace_mutate", { request });
  const query = (request) => host.invoke("workspace_query", { request });
  const path = join(host.root, "Ship notes");
  await mkdir(path);
  const { id: project } = await mutate({ kind: "connectProject", path, org });
  const { id: thread } = await mutate({ kind: "newThread", space: project, title: "Draft notes" });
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
  };
  await mutate({ kind: "saveEntry", entry });
  const [memo] = await entries();
  assert.equal(memo.kind, "memo");
  assert.equal(memo.source, original.id);
  assert.equal(memo.sourceThread, thread);
  await mutate({
    kind: "saveEntry",
    entry: { ...entry, id: memo.id, title: "Reviewed draft", body: "Revised memo", source: null },
  });
  const [edited, extra] = await entries();
  assert.equal(extra, undefined);
  assert.equal(edited.id, memo.id);
  assert.equal(edited.kind, "memo");
  assert.equal(edited.title, "Reviewed draft");
  assert.equal(edited.body, "Revised memo");
  assert.equal(edited.source, original.id);
  assert.equal(edited.sourceRef, `msg:#${original.id}`);
  assert.equal(edited.sourceThread, thread);
});
