import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Script } from "node:vm";
import { JSDOM } from "jsdom";
const lists = await readFile("integrations/webview/recognition.json", "utf8");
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
        new Script(`(${script})(${JSON.stringify(input)}, ${lists})`).runInContext(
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

test("contact review matches names and labels and fills through the native setter", async (t) => {
  const code = await readFile("integrations/webview/contact-form.js", "utf8");
  const url = "https://form.example.test/edit";
  const dom = new JSDOM(
    '<form><label>이메일<input type=email></label><input name="full_name"><input name=email autocomplete=off><input name=credit_card><input aria-label="Phone number"></form>',
    { url, runScripts: "outside-only" },
  );
  t.after(() => dom.window.close());
  const { document, HTMLElement } = dom.window;
  HTMLElement.prototype.getClientRects = () => [{ width: 100, height: 24 }];
  const run = dom.window.eval(`(request) => (${code})(request, ${lists})`);
  const preview = run({ kind: "preview", url });
  assert.deepEqual(
    Array.from(preview.fields, (field) => field.key),
    ["email", "name", "tel"],
  );
  const input = document.querySelector("input");
  const native = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value");
  Object.defineProperty(input, "value", {
    get: native.get,
    set: () => assert.fail("intercepted setter"),
  });
  const events = [];
  document.addEventListener("input", (event) => events.push(event.target.value));
  const result = run({
    kind: "fill",
    url,
    revision: preview.revision,
    fields: [{ ...preview.fields[0], value: "fixture@example.test" }],
  });
  assert.equal(result.filled, 1);
  assert.deepEqual(events, ["fixture@example.test"]);
});
