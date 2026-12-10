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
  assert.equal(root.querySelector("button"), null);
  display(
    root,
    "notices",
    {
      writable: false,
      items: [{ id: 8, title: "<unsafe>", body: "Hello", sender: "Team", unread: true }],
    },
    dispatch,
  );
  assert.equal(root.querySelector("unsafe"), null);
  assert.equal(root.querySelector("button"), null);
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

test("a deployment requires choosing the reviewed repository, run and commit on the authorized phone", async (t) => {
  const { display } = await import("../../integrations/mobile/dashboard.mjs");
  const dom = new JSDOM("<main></main>");
  t.after(() => dom.window.close());
  const panel = dom.window.document.querySelector("main");
  const actions = [];
  const items = [
    {
      id: "ticket",
      repository: "work/site",
      run: "42",
      environment: 88,
      commit: "a".repeat(40),
      state: "pending",
      account: "Team",
    },
  ];
  display(panel, "deployments", { writable: false, items }, (p) => actions.push(p));
  assert.equal(panel.querySelector("button"), null);
  display(panel, "deployments", { writable: true, items }, (p) => actions.push(p));
  assert.match(panel.textContent, /work\/site/);
  assert.match(panel.textContent, /42/);
  assert.match(panel.textContent, /a{40}/);
  assert.deepEqual(actions, []);
  const allow = [...panel.querySelectorAll("button")].find(
    (el) => el.textContent === "Approve deployment",
  );
  assert.ok(allow);
  allow.click();
  assert.deepEqual(actions, [{ kind: "resolveDeployment", id: "ticket", approve: true }]);
});
