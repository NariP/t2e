import assert from "node:assert/strict";
import test from "node:test";
import { isHtmlPath, pageSandbox } from "../src/lib/html-preview.ts";

test("only HTML files offer the rendered view", () => {
  for (const path of ["docs/page.html", "INDEX.HTM", "/abs/dir/a.b.html"])
    assert.equal(isHtmlPath(path), true, path);
  for (const path of ["page.tsx", "html", "notes.html.md", ""])
    assert.equal(isHtmlPath(path), false, path);
});

test("a framed page runs its scripts but can never move the app window or open another", () => {
  for (const phone of [true, false]) {
    const flags = pageSandbox(phone).split(" ");
    assert.ok(flags.includes("allow-scripts"), `scripts run (phone=${phone})`);
    for (const flag of flags) assert.ok(!/top-navigation|popups/.test(flag), flag);
  }
});

test("a page keeps its own origin on the Mac and none on the phone, where it shares the app's address", () => {
  assert.ok(pageSandbox(false).split(" ").includes("allow-same-origin"));
  assert.ok(!pageSandbox(true).split(" ").includes("allow-same-origin"));
});
