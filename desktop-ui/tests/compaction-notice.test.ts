import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { JSDOM } from "jsdom";

const components = resolve(import.meta.dirname, "../src/components");
const component = (file: string) => readFileSync(resolve(components, file), "utf8");

test("the compaction notice sits at the end of the transcript, not above the composer", () => {
  const timeline = component("virtual-messages.tsx");
  assert.match(
    timeline,
    /<CompactionNotice session=\{session\} \/>\s*<FollowupList/u,
    "the notice is the last transcript line before queued follow-ups",
  );
  for (const dock of ["project-workspace.tsx", "today-workspace.tsx", "remote-app.tsx"])
    assert.doesNotMatch(component(dock), /CompactionNotice/u, `${dock} keeps it out of the dock`);
});

test("the context ring breathes while the conversation is being compacted", () => {
  assert.match(
    component("context-indicator.tsx"),
    /data-compacting=\{isCompacting\(session\) \|\| undefined\}/u,
  );
  const css = component("context-indicator.css");
  const { window } = new JSDOM(`<style>${css}</style>
    <button class="context-indicator" data-compacting="true"><svg class="context-ring"></svg></button>
    <button class="context-indicator"><svg class="context-ring"></svg></button>`);
  const [busy, idle] = [...window.document.querySelectorAll("svg")];
  assert.match(window.getComputedStyle(busy).animation, /context-breathe/u);
  assert.doesNotMatch(window.getComputedStyle(idle).animation, /context-breathe/u);
  assert.match(
    css,
    /prefers-reduced-motion: reduce\)[\s\S]*\.context-indicator\[data-compacting\] \.context-ring[\s\S]*animation: none/u,
  );
});
