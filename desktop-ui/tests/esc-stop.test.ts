import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { JSDOM } from "jsdom";
import { escapeAction, requestStop, stopping, unansweredRequest } from "../src/lib/stopping.ts";

const src = resolve(import.meta.dirname, "../src");
const read = (file: string) => readFileSync(resolve(src, file), "utf8");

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
});

test("the shared composer wires Escape and the stop button to the same guarded stop", () => {
  const composer = read("components/chat-composer.tsx");
  assert.match(composer, /escapeAction\(\{/u);
  assert.match(composer, /title="중단 \(Esc\)"/u);
  assert.match(composer, /disabled=\{actions\.stopDisabled \|\| actions\.stopping\}/u);
  assert.match(composer, /onClick=\{onStop\}/u);
  for (const view of ["today-workspace.tsx", "project-workspace.tsx", "remote-app.tsx"]) {
    const text = read(`components/${view}`);
    assert.match(text, /useStopControls\(/u, `${view} shows the stop immediately`);
    assert.match(text, /\.\.\.stopControls,/u, `${view} can hand the request back`);
  }
});

test("the reply slot says it is stopping, and waiting text breathes without dots", () => {
  const timeline = read("components/virtual-messages.tsx");
  assert.match(timeline, /isStopping \? "중단하는 중…"/u);
  assert.match(read("components/task-results.tsx"), /"생각하는 중…"/u);
  assert.doesNotMatch(read("components/chat-progress.tsx"), /chat-progress-dots/u);
  const css = read("components/chat-progress.css");
  const { window } = new JSDOM(`<style>${css}</style><output class="chat-progress">x</output>`);
  const node = window.document.querySelector(".chat-progress");
  assert.ok(node);
  assert.match(window.getComputedStyle(node).animation, /t2e-breathe/u);
  assert.match(
    css,
    /prefers-reduced-motion: reduce\)[\s\S]*\.chat-progress[\s\S]*animation: none/u,
  );
});
