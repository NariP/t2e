import assert from "node:assert/strict";
import test from "node:test";
import { uiClock } from "../support/ui-clock.mjs";
import { bundleScreen, mountScreen } from "./render-harness.mjs";

test("each quick-search keystroke reads every saved request once and re-reads none when the search is unchanged", async (t) => {
  const view = mountScreen(await bundleScreen({ SearchDialog: "@/app/dialogs" }));
  t.after(() => view.close());
  const clock = uiClock({ minimum: 150 });
  clock.attach(view.window);
  let reads = 0;
  const tasks = Array.from({ length: 300 }, (_, i) => ({
    id: String(i),
    org: "personal",
    agent: "Codex",
    state: "draft",
    get text() {
      reads++;
      return `Saved request ${i}`;
    },
  }));
  const props = {
    open: true,
    onOpenChange() {},
    tasks,
    onNavigate() {},
    onTask() {},
  };
  await view.render("SearchDialog", props);
  const input = view.doc.querySelector('input[aria-label="Search"]');
  assert.ok(input);
  const waitDebounce = async () => {
    await clock.advance(150);
    await view.settle();
  };
  for (const value of ["z", "zq", "zqx"]) {
    reads = 0;
    await view.type(input, value);
    await waitDebounce();
    assert.equal(reads, tasks.length, `typing "${value}"`);
  }
  assert.ok(view.doc.querySelector(".search-empty"));
  reads = 0;
  await view.type(input, "request 29");
  await waitDebounce();
  assert.equal(reads, tasks.length + 5, "one pass to match, then the five shown");
  assert.equal(view.doc.querySelector(".search-results").children.length, 5);
  reads = 0;
  await view.render("SearchDialog", { ...props });
  assert.equal(reads, 0, "a parent render with the same search");
});
