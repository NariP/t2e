import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { cssInventory, cssProblems, cssStats } from "../../scripts/desktop-css.mjs";
import { inspectDesktopUi } from "../../scripts/desktop-ui-guards.mjs";
import { compareScreens } from "../desktop/style-comparison.mjs";

test("screen comparison identifies style changes, added and missing elements and views", () => {
  const before = { home: [{ tag: "p", height: 12 }, { tag: "span" }], desk: [] };
  const after = { home: [{ tag: "p", height: 13 }], more: [] };
  assert.deepEqual(compareScreens(before, before), []);
  assert.deepEqual(
    compareScreens(before, after).map((d) => d.field),
    ["height", "element", "screen", "screen"],
  );
});
test("CSS limits count actual tag selectors, declarations and new files", () => {
  const code =
    '.a > button:hover, .b svg { color: inherit !important; }\n.icon-button, [data-slot="button"] { padding:0; }\n';
  assert.deepEqual(cssStats(code), { lines: 2, important: 1, tags: 1 });
  assert.equal(cssStats("body {}\n\n").lines, 2);
  assert.equal(
    cssProblems(new Map([["new.css", code.repeat(151)]]), { lines: 301, important: 150, tags: 150 })
      .length,
    4,
  );
  assert.deepEqual(
    cssProblems(new Map([["new.css", code.repeat(150)]]), {
      lines: 300,
      important: 150,
      tags: 150,
    }),
    [],
  );
});
test("the desktop styles keep the split files small and halve overrides", async () => {
  const { files, stats } = await cssInventory();
  for (const name of ["workbench.css", "components/bots.css", "dashboard.css"])
    assert.ok(cssStats(files.get(name) ?? "").lines <= 600, name);
  assert.ok(stats.lines <= 17049);
  assert.ok(stats.important <= 42);
  assert.ok(stats.tags <= 94);
});

test("the desktop guard rejects a new stylesheet above 300 lines and excess tag overrides", async (t) => {
  const root = await mkdtemp(resolve("desktop-ui/node_modules/css-budget-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(resolve(root, "index.css"), "");
  await writeFile(resolve(root, "panel.css"), ".action button { padding: 0; }\n".repeat(301));
  const issues = await inspectDesktopUi(root);
  assert.ok(issues.some((p) => p.file === "panel.css" && p.line === 301));
  assert.ok(issues.some((p) => p.message.startsWith("CSS tags:")));
});
