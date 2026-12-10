import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import { Script } from "node:vm";
import { JSDOM } from "jsdom";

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
  async function wait(read) {
    for (let i = 0; i < 120; i++) {
      if (read()) return;
      await new Promise((ok) => setTimeout(ok, 15));
    }
    assert.fail(w.document.body.textContent);
  }
  send("flowchart LR\nA[Queue] --> B[Done]", w.parent);
  await wait(() => w.document.querySelector("#figure svg"));
  const fig = w.document.querySelector("#figure");
  assert.match(fig.textContent, /Queue/);
  assert.match(fig.textContent, /Done/);
  assert.equal(fig.querySelector("script,foreignObject,a"), null);
  const html = fig.innerHTML;
  send("broken diagram", null);
  await new Promise((ok) => setTimeout(ok, 25));
  assert.equal(fig.innerHTML, html);
  send("broken diagram", w.parent);
  await wait(() => w.document.querySelector("output").textContent.includes("Cannot render"));
  assert.equal(fig.childElementCount, 0);
});
