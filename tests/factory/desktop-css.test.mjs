import assert from "node:assert/strict";
import test from "node:test";
import { cssProblems, cssStats } from "../../scripts/desktop-css.mjs";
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
