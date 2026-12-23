import assert from "node:assert/strict";
import test from "node:test";
import { escapeAction, requestStop, stopping, unansweredRequest } from "../src/lib/stopping.ts";

test("Escape does one thing at a time and stops a run only when nothing else claims it", () => {
  const idle = { composing: false, editing: false, menuOpen: false, running: false };
  assert.equal(escapeAction({ ...idle, running: true }), "stop");
  assert.equal(escapeAction({ ...idle, running: true, composing: true }), "ignore");
  assert.equal(escapeAction({ ...idle, running: true, menuOpen: true }), "menu");
  assert.equal(escapeAction({ ...idle, running: true, editing: true }), "cancelEdit");
  assert.equal(escapeAction({ ...idle, running: true, editing: true, menuOpen: true }), "menu");
  assert.equal(escapeAction(idle), "ignore");
});

test("a stop shows right away and clears when the run is no longer active", () => {
  const seen: boolean[] = [];
  const off = stopping.subscribe(() => seen.push(stopping.has("a")));
  assert.equal(stopping.has("a"), false);
  stopping.mark("a");
  assert.equal(stopping.has("a"), true);
  assert.equal(stopping.has("b"), false);
  stopping.clear("a");
  stopping.clear("a");
  assert.deepEqual(seen, [true, false]);
  off();
});

test("a stop that could not be requested stops saying it is stopping", async () => {
  await assert.rejects(
    requestStop("c", () => Promise.reject(new Error("offline"))),
    /offline/u,
  );
  assert.equal(stopping.has("c"), false);
  await requestStop("c", async () => undefined);
  assert.equal(stopping.has("c"), true);
  stopping.clear("c");
});

test("only a request that has no answer yet is offered back to the composer", () => {
  const user = { role: "user", text: "Fix the login bug" };
  assert.equal(unansweredRequest({ status: "running", messages: [user] }), "Fix the login bug");
  assert.equal(unansweredRequest({ status: "queued", messages: [user] }), "Fix the login bug");
  assert.equal(
    unansweredRequest({
      status: "running",
      messages: [user, { role: "assistant", text: "On it" }],
    }),
    undefined,
  );
  assert.equal(unansweredRequest({ status: "done", messages: [user] }), undefined);
  assert.equal(
    unansweredRequest({ status: "running", messages: [{ ...user, internal: true }] }),
    undefined,
  );
  assert.equal(unansweredRequest(undefined), undefined);
  assert.equal(unansweredRequest({ status: "running", messages: [] }, "Just sent"), "Just sent");
  assert.equal(unansweredRequest({ status: "running", messages: [user] }, "Next"), user.text);
  assert.equal(unansweredRequest({ status: "done", messages: [] }, "Just sent"), undefined);
});
