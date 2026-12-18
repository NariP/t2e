import assert from "node:assert/strict";
import test from "node:test";
import { type Destination, emptyHistory, neighbor, visit } from "../src/lib/navigation-history.ts";

test("history is capped, deduplicated, and only branches on a new destination", () => {
  let state = emptyHistory;
  for (let i = 0; i < 55; i++) state = visit(state, { page: "bots", org: "all", botId: String(i) });
  assert.equal(state.entries.length, 50);
  assert.equal(state.entries[0].botId, "5");
  const back = { ...state, index: 48 };
  assert.equal(visit(back, { ...back.entries[48] }), back);
  const changed = visit(back, { page: "connections", org: "all", tab: "remote" });
  assert.equal(changed.entries.length, 50);
  assert.equal(
    neighbor(changed, 1, () => true),
    -1,
  );
  assert.equal(state.entries[49].botId, "54");
});

test("skips missing projects and conversations in both directions without visiting the same screen", () => {
  const start: Destination = { page: "home", org: "all" };
  const project: Destination = { page: "projects", org: "all", projectId: "gone", paneId: "a" };
  const chat: Destination = { ...project, projectId: "kept", sessionId: "deleted" };
  const bot: Destination = { page: "bots", org: "all", botId: "bot" };
  const state = [start, bot, project, chat, bot].reduce(visit, emptyHistory);
  const exists = (target: Destination) =>
    target.projectId !== "gone" && target.sessionId !== "deleted";
  assert.equal(neighbor(state, -1, exists), 0);
  assert.equal(neighbor({ ...state, index: 1 }, 1, exists), -1);
  const first = visit(visit(emptyHistory, project), { ...project, sessionId: "created" });
  assert.equal(first.entries.length, 1);
  assert.equal(first.entries[0].sessionId, "created");
});

test("earlier visits to a draft follow its pane when the first message creates a conversation", () => {
  const left: Destination = { page: "projects", org: "all", projectId: "p", paneId: "left" };
  const right = { ...left, paneId: "right" };
  const created = { ...left, sessionId: "thread" };
  const before = [left, right, left].reduce(visit, emptyHistory);
  const after = visit(before, created);
  assert.deepEqual(after.entries, [created, right, created]);
  assert.equal(before.entries[0].sessionId, undefined);
});
