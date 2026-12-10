import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("an approved agent step runs in its existing hidden organization tab and returns a draft without reopening or sending", async (t) => {
  const backend = await makeWorkspaceHost(t);
  const action = (request) => backend.invoke("workspace_mutate", { request });
  const thread = (
    await action({ kind: "newThread", space: "today:personal", title: "Background review" })
  ).id;
  const url = "https://portal.example.test/review";
  const request = { action: "search", url, text: "approved search" };
  const answer = ["```t2e-browser-request", JSON.stringify(request), "```"].join("\n");
  await action({ kind: "localExchange", id: thread, text: "Review a search", answer });
  const events = [];
  const app = mountDesktop(await buildDesktop(), {
    invoke: (cmd, args) => {
      if (cmd === "browser_page") {
        events.push({ command: cmd, args: structuredClone(args) });
        if (args.action.kind === "inspect")
          return Promise.resolve({
            ok: true,
            started: 27,
            title: "My page",
            heading: "My heading",
            links: [],
            buttons: [],
            search: true,
          });
        return Promise.resolve({ ok: true });
      }
      if (cmd === "browser_control") {
        events.push({ command: cmd, args: structuredClone(args) });
        return Promise.resolve(null);
      }
      return backend.invoke(cmd, args);
    },
  });
  t.after(app.close);
  app.doc.defaultView.HTMLElement.prototype.getBoundingClientRect = () => ({
    top: 150,
    left: 240,
    right: 650,
    bottom: 450,
    x: 240,
    y: 150,
    width: 410,
    height: 300,
  });
  await app.click("Browser");
  await app.field("Website address", url);
  await app.click("New tab");
  await app.find(
    () => events.find((e) => e.args.request?.kind === "show"),
    "open organization tab",
  );
  await app.click("Workspace");
  await app.click("Open Background review");
  await app.find(() => events.at(-1)?.args.request?.kind === "hide", "native tab hidden");
  const rendered = events.length;
  assert.equal(events.filter((e) => e.command === "browser_page").length, 0);
  await app.click("Run reviewed step in background tab");
  await app.find(
    () => app.doc.body.textContent.includes("Search field filled"),
    "agent action completed",
  );
  assert.deepEqual(
    events.slice(rendered).map((e) => e.args.action?.kind),
    ["inspect", "search"],
  );
  assert.deepEqual(events.at(-1).args.action, {
    kind: "search",
    started: 27,
    text: "approved search",
  });
  assert.equal(events.at(-1).args.org, "personal");
  assert.equal(events.at(-1).args.url, url);
  await app.click("Use browser result in draft");
  assert.match(app.doc.querySelector(".thread textarea").value, /Search field filled/);
  assert.equal(backend.calls.filter((c) => c.command === "workspace_run").length, 0);
});
