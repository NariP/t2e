import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
test("a reviewed login fills one empty login form at the exact HTTPS document and cannot submit or export a saved password", async () => {
  const code = await readFile("integrations/webview/login-form.js", "utf8");
  const page = (
    url = "https://accounts.example.test/login",
    action = "/session",
    auto = "current-password",
  ) => {
    const dom = new JSDOM(
      `<form action="${action}"><input autocomplete="username"><input type=password autocomplete="${auto}"><button>Submit</button></form>`,
      { url, runScripts: "outside-only" },
    );
    dom.window.HTMLElement.prototype.getClientRects = () => [{ width: 100, height: 24 }];
    return {
      dom,
      run: (call) => dom.window.eval(`(${code.trim().replace(/;$/, "")})(${JSON.stringify(call)})`),
    };
  };
  const { dom, run } = page();
  let sent = 0;
  dom.window.document.querySelector("form").onsubmit = () => {
    sent++;
    return false;
  };
  const check = { url: "https://accounts.example.test/login", kind: "review" };
  const preview = run(check);
  assert.equal(preview.ok, true);
  const fill = {
    ...check,
    kind: "fill",
    started: preview.started,
    username: "synthetic",
    password: "fixture-password",
  };
  assert.deepEqual(JSON.parse(JSON.stringify(run(fill))), { ok: true });
  assert.equal(dom.window.document.querySelector("input[type=password]").value, "fixture-password");
  assert.equal(run(fill).ok, false);
  assert.equal(sent, 0);
  for (const args of [
    ["https://other.example.test/login"],
    [check.url, "https://other.example.test/session"],
    [check.url, "/session", "new-password"],
  ]) {
    const other = page(...args);
    assert.equal(other.run(fill).ok, false);
    other.dom.window.close();
  }
  dom.window.close();
});
