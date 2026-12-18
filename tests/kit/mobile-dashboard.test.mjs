import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
test("paired phone views display only scoped results and offer actions only for permitted devices", async (t) => {
  const { display } = await import("../../integrations/mobile/dashboard.mjs");
  const dom = new JSDOM("<main></main>");
  t.after(() => dom.window.close());
  const root = dom.window.document.querySelector("main");
  const actions = [];
  const dispatch = (request) => actions.push(request);
  display(
    root,
    "board",
    { writable: false, items: [{ prompt: "Check report", state: "ready", project: "Demo" }] },
    dispatch,
  );
  assert.match(root.textContent, /Check report/);
  assert.ok(!root.querySelector("button"));
  display(
    root,
    "notices",
    {
      writable: false,
      items: [{ id: 8, title: "<unsafe>", body: "Hello", sender: "Team", unread: true }],
    },
    dispatch,
  );
  assert.ok(!root.querySelector("unsafe"));
  assert.ok(!root.querySelector("button"));
  display(
    root,
    "notices",
    {
      writable: true,
      items: [{ id: 8, title: "<unsafe>", body: "Hello", sender: "Team", unread: true }],
    },
    dispatch,
  );
  root.querySelector("button").click();
  assert.deepEqual(actions, [{ kind: "markRead", id: 8 }]);
  display(
    root,
    "today",
    { writable: false, items: [{ kind: "todo", title: "Review", day: "2026-12-09", done: true }] },
    dispatch,
  );
  assert.match(root.textContent, /Review/);
});
