import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("an assistant browser step requires an explicit review in the same organization", async (t) => {
  const host = await makeWorkspaceHost(t);
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today:personal", title: "Web proposal" },
  });
  const fence = (a) => ["```t2e-browser-request", JSON.stringify(a), "```"].join("\n");
  const proposal = fence({ url: "https://portal.example.test/compose", action: "publish" });
  const rejected = fence({ url: "file:///tmp/invalid", action: "script" });
  await host.invoke("workspace_mutate", {
    request: {
      kind: "localExchange",
      id,
      text: proposal,
      answer: [proposal, rejected].join("\n\n"),
    },
  });
  const calls = [];
  const view = mountDesktop(await buildDesktop(), {
    invoke(command, args) {
      if (command === "chrome_review_receipts") {
        calls.push({ command, args: structuredClone(args) });
        return Promise.resolve([
          { step: "publish", state: "dispatched", origin: "https://portal.example.test", at: 400 },
        ]);
      }
      if (
        command === "browser_page" ||
        command === "browser_control" ||
        command === "chrome_open_url"
      ) {
        calls.push({ command, args: structuredClone(args) });
        return Promise.resolve(null);
      }
      return host.invoke(command, args);
    },
  });
  t.after(view.close);
  await view.click("Workspace");
  await view.click("Open Web proposal");
  await view.button("Review proposed browser step");
  const controls = [...view.doc.querySelectorAll("article button")].filter(
    (b) => b.textContent === "Review proposed browser step",
  );
  assert.equal(controls.length, 1);
  assert.ok(view.doc.body.textContent.includes("Unsupported browser request"));
  assert.equal(calls.length, 0);
  await view.click("Review in conversation Chrome group");
  await view.find(
    () => calls.some((call) => call.command === "chrome_open_url"),
    "selected Chrome group opened",
  );
  assert.deepEqual(calls, [
    {
      command: "chrome_open_url",
      args: {
        organizationId: "personal",
        profileId: null,
        threadId: id,
        url: "https://portal.example.test/compose",
      },
    },
  ]);
  await view.click("Check shared Chrome results");
  await view.click("Use result in draft");
  assert.match(
    view.doc.querySelector(".thread textarea").value,
    /portal.example.test.*publish.*dispatched/,
  );
  assert.equal(calls.filter((c) => c.command === "chrome_review_receipts")[0].args.threadId, id);
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 0);
  await view.click("Review proposed browser step");
  await view.find(
    () => view.doc.body.textContent.includes("Requested step · Review publication"),
    "requested step",
  );
  assert.equal(
    view.doc.querySelector('input[type="url"]').value,
    "https://portal.example.test/compose",
  );
  assert.equal(
    [...view.doc.querySelectorAll("select")].find((s) =>
      s.closest("label")?.textContent.includes("Browser organization"),
    ).value,
    "personal",
  );
  assert.equal(calls.filter((c) => c.command === "browser_page").length, 0);
});
