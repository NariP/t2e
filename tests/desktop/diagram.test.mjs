import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import { Script } from "node:vm";
import { JSDOM } from "jsdom";
import { waitFor } from "./dom-fixture.mjs";

test("the packaged Mermaid engine renders a local flowchart, rejects invalid input and ignores a foreign frame", async (t) => {
  const dom = new JSDOM(await readFile("public/diagrams/index.html", "utf8"), {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://fixture.invalid/diagrams/index.html",
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  Object.assign(w, { structuredClone, TextEncoder, TextDecoder });
  Object.assign(w.SVGElement.prototype, {
    getBBox() {
      return { x: 0, y: 0, width: 60, height: 20 };
    },
    getComputedTextLength() {
      return 60;
    },
  });
  for (const file of [
    createRequire(import.meta.url).resolve("mermaid/dist/mermaid.min.js"),
    "public/diagrams/frame.js",
  ])
    new Script(await readFile(file, "utf8")).runInContext(dom.getInternalVMContext());
  function send(source, sender) {
    w.dispatchEvent(
      new w.MessageEvent("message", { source: sender, data: { type: "t2e-diagram", source } }),
    );
  }
  const wait = (read, name) =>
    waitFor(read, name, { timeout: 5000, interval: 15, doc: w.document });
  send("flowchart LR\nA[Queue] --> B[Done]", w.parent);
  await wait(() => w.document.querySelector("#figure svg"), "the rendered flowchart");
  const fig = w.document.querySelector("#figure");
  assert.match(fig.textContent, /Queue/);
  assert.match(fig.textContent, /Done/);
  assert.ok(!fig.querySelector("script,foreignObject,a"));
  const html = fig.innerHTML;
  send("broken diagram", null);
  await assert.rejects(w.mermaid.render("later-request", "broken diagram"));
  assert.equal(fig.innerHTML, html);
  send("broken diagram", w.parent);
  await wait(
    () => w.document.querySelector("output").textContent.includes("Cannot render"),
    "the notice for a diagram that cannot be drawn",
  );
  assert.equal(fig.childElementCount, 0);
});
