import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Script } from "node:vm";
import { JSDOM } from "jsdom";
test("contact form review returns field names only, binds the exact document and fills only confirmed fields", async (t) => {
  const script = await readFile(
    new URL("../../integrations/webview/contact-form.js", import.meta.url),
    "utf8",
  );
  const dom = new JSDOM(
    `<form><input autocomplete="name"><input autocomplete="organization"><input autocomplete="address-level2" value="already filled"><input type="hidden" autocomplete="country-name"></form><form><input autocomplete="name"><input type="password"></form><form action="https://other.test/post"><input autocomplete="organization"></form><form><input autocomplete="one-time-code"><input autocomplete="country-name"></form>`,
    { url: "https://form.example.test/edit", runScripts: "outside-only" },
  );
  t.after(() => dom.window.close());
  const { document, HTMLElement } = dom.window;
  HTMLElement.prototype.getClientRects = () => [{ width: 200, height: 20 }];
  const submit = [];
  document.addEventListener("submit", () => submit.push(1));
  function run(input) {
    return JSON.parse(
      JSON.stringify(
        new Script(`(${script})(${JSON.stringify(input)})`).runInContext(
          dom.getInternalVMContext(),
        ),
      ),
    );
  }
  const scan = run({ kind: "preview", url: "https://form.example.test/edit" });
  assert.deepEqual(
    scan.fields.map((f) => f.key),
    ["name", "organization"],
  );
  assert.equal(JSON.stringify(scan).includes("already filled"), false);
  const fill = {
    kind: "fill",
    url: scan.url,
    revision: scan.revision,
    fields: [{ ...scan.fields[0], value: "Example Name" }],
  };
  assert.equal(run({ ...fill, url: "https://another.test/" }).ok, false);
  assert.equal(run({ ...fill, revision: -1 }).ok, false);
  assert.equal(run({ ...fill, fields: [{ ...fill.fields[0], key: "country-name" }] }).ok, false);
  assert.equal(document.querySelector("input").value, "");
  assert.equal(run(fill).filled, 1);
  assert.equal(document.querySelector("input").value, "Example Name");
  assert.equal(document.querySelector('[autocomplete="organization"]').value, "");
  assert.equal(run(fill).ok, false);
  assert.deepEqual(submit, []);
});
