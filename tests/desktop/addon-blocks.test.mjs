import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  installDirect,
  openConversation,
  sampleAddon,
  seedConversation,
} from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { settledRender } from "./conversation-helpers.mjs";

const fence = (value) => `\`\`\`t2e-addon\n${JSON.stringify(value)}\n\`\`\``;
const block = (view, title) =>
  view.find(
    () => view.doc.querySelector(`figure.chat-addon-block[aria-label="${title}"]`),
    `${title} block`,
  );
function runFrame(frame) {
  const dom = new JSDOM(frame.getAttribute("srcdoc"), { runScripts: "dangerously" });
  return dom.window;
}

test("an add-on reply shows two test results as a table inside that message", async (t) => {
  const app = await openApp(t, { language: "ko" });
  await installDirect(app, sampleAddon());
  const answer = `Two checks finished.\n\n${fence({
    addon: "Sample board",
    title: "Test results",
    view: {
      type: "table",
      columns: ["Test", "Result"],
      rows: [
        ["Login check", "Passed"],
        ["Export check", "Failed"],
      ],
    },
  })}`;
  await seedConversation(app, { title: "Result review", text: "Show the results", answer });
  const view = await app.restart();
  await openConversation(view, "Result review");
  const figure = await block(view, "Test results");
  const message = figure.closest(".virtual-message");
  assert.ok(message, "the block sits in a chat message row");
  assert.match(message.textContent, /Two checks finished\./);
  const frame = figure.querySelector("iframe");
  assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
  const inner = runFrame(frame).document;
  const rows = [...inner.querySelectorAll("tbody tr")].map((tr) =>
    [...tr.querySelectorAll("td")].map((td) => td.textContent),
  );
  assert.deepEqual(rows, [
    ["Login check", "Passed"],
    ["Export check", "Failed"],
  ]);
  assert.deepEqual(
    [...inner.querySelectorAll("th")].map((th) => th.textContent),
    ["Test", "Result"],
  );
});

test("HTML and JavaScript strings in a chat body and in add-on block text stay text and never run", async (t) => {
  const app = await openApp(t, { language: "ko" });
  await installDirect(app, sampleAddon());
  const attack = `<img src="x" onerror="window.__ranHost=1"><script>window.__ranHost=2</script>`;
  const blockAttack = `<script>window.__ranFrame=1</script><img src=x onerror="window.__ranFrame=2">`;
  const answer = `Body text ${attack} ends here.\n\n${fence({
    addon: "Sample board",
    title: "Unsafe values",
    view: { type: "list", items: [blockAttack, "javascript:window.__ranFrame=3"] },
  })}`;
  await seedConversation(app, { title: "Unsafe review", text: attack, answer });
  const view = await app.restart();
  await openConversation(view, "Unsafe review");
  const figure = await block(view, "Unsafe values");
  await settledRender(view);
  const w = view.doc.defaultView;
  assert.equal(w.__ranHost, undefined);
  const main = view.doc.querySelector("main");
  assert.equal(main.querySelectorAll("script").length, 0);
  assert.equal(main.querySelectorAll("img[onerror]").length, 0);
  assert.ok(main.textContent.includes("ends here."));
  const srcdoc = figure.querySelector("iframe").getAttribute("srcdoc");
  assert.ok(srcdoc.includes("&lt;script&gt;window.__ranFrame=1&lt;/script&gt;"));
  assert.match(srcdoc, /script-src 'nonce-[0-9a-f]+'/);
  const inner = runFrame(figure.querySelector("iframe"));
  await view.find(() => inner.document.readyState === "complete", "block document loaded");
  assert.equal(inner.__ranFrame, undefined);
  assert.equal(inner.document.querySelectorAll("img").length, 0);
  assert.equal(inner.document.querySelectorAll("script").length, 0);
  assert.deepEqual(
    [...inner.document.querySelectorAll("li")].map((li) => li.textContent),
    [blockAttack, "javascript:window.__ranFrame=3"],
  );
});

test("a simulator block redraws its graph when its slider moves, and a request for another add-on's action does nothing", async (t) => {
  const app = await openApp(t, { language: "ko" });
  await installDirect(app, sampleAddon());
  const answer = [
    {
      addon: "Sample board",
      title: "Load simulator",
      view: { type: "simulator", label: "Load", min: 1, max: 5, initial: 2, values: [1, 3, 2, 4] },
    },
    {
      addon: "Sample board",
      title: "Load data",
      view: { type: "table", columns: ["Step"], rows: [["One"]] },
    },
  ]
    .map(fence)
    .join("\n\n");
  await seedConversation(app, { title: "Simulator review", text: "Simulate", answer });
  const view = await app.restart();
  await openConversation(view, "Simulator review");
  const w = view.doc.defaultView;
  const simulator = await block(view, "Load simulator");
  assert.ok(!simulator.querySelector("iframe"), "the slider and graph run no script in a frame");
  const points = () => simulator.querySelector("polyline").getAttribute("points");
  const before = points();
  assert.ok(before.length > 0);
  const thumb = simulator.querySelector('[role="slider"]');
  assert.equal(thumb.getAttribute("aria-valuenow"), "2");
  thumb.dispatchEvent(new w.KeyboardEvent("keydown", { key: "End", bubbles: true }));
  await view.find(() => simulator.querySelector("output")?.textContent === "5", "level 5");
  assert.notEqual(points(), before);
  const figure = await block(view, "Load data");
  const frame = figure.querySelector("iframe");
  assert.equal(frame.getAttribute("sandbox"), "allow-scripts", "no same-origin access to the app");
  const scripts = () => app.backend.calls.filter((c) => c.command === "artifact_script").length;
  const sent = scripts();
  w.dispatchEvent(
    new w.MessageEvent("message", {
      data: { type: "run", script: "scripts/send.json" },
      source: w,
    }),
  );
  await settledRender(view);
  assert.ok(!figure.querySelector("output"), "a message from outside the block is ignored");
  w.dispatchEvent(
    new w.MessageEvent("message", {
      data: { type: "run", addon: "another-addon", script: "scripts/send.json" },
      source: frame.contentWindow,
    }),
  );
  await view.find(
    () => figure.querySelector("output")?.textContent.includes("실행하지 않아요"),
    "refusal",
  );
  await settledRender(view);
  assert.equal(scripts(), sent, "no add-on action ran");
});
