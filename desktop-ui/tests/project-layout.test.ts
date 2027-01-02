import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultRunner, rememberGuideRunner } from "../src/lib/default-runner.ts";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import { newPane } from "../src/lib/project-layout.ts";
import * as l from "../src/lib/project-layout.ts";
const opened = () => l.openProject(l.fresh(), "a", "Project A");
test("removing a project closes only its panels, including split sessions", () => {
  let d = l.split(opened());
  d = l.openProject(d, "b", "Project B");
  const kept = l.currentTab(d);
  d = l.reconcileProjects(d, new Set(["a"]), (id) => id);
  assert.deepEqual(
    d.tabs.map((tab) => tab.id),
    [kept.id],
  );
  assert.equal(d.active, kept.id);
  d = l.reconcileProjects(d, new Set(["b"]), (id) => id);
  assert.equal(d.tabs.length, 1);
  assert.equal(l.projectId(l.currentTab(d)), undefined);
});
test("one tab per project, reopening focuses without creating another session", () => {
  let d = opened();
  const id = d.active;
  const pane = l.focusedPane(l.currentTab(d)).id;
  d = l.openProject(d, "b", "Project B");
  assert.equal(d.tabs.length, 2);
  d = l.openProject(d, "a", "Project A");
  assert.equal(d.active, id);
  assert.equal(d.tabs.length, 2);
  assert.equal(l.currentTab(d).panes.length, 1);
  assert.equal(l.focusedPane(l.currentTab(d)).id, pane);
});
test("splits stay in their project and layouts survive project switching", () => {
  let d = l.split(opened());
  const a = d.active;
  const panes = l.currentTab(d).panes;
  assert.ok(panes.every((p) => p.projectId === "a"));
  assert.equal(d.tabs.length, 1);
  d = l.openProject(d, "b", "Project B");
  assert.equal(l.currentTab(d).panes.length, 1);
  d = l.select(d, a);
  assert.deepEqual(l.currentTab(d).panes, panes);
});
test("sidebar sessions open in the owning project, existing sessions focus without duplicates", () => {
  let d = l.openProject(opened(), "b", "Project B");
  const b = d.active;
  const saved = l.newPane({ projectId: "a", sessionId: "saved", provider: "codex" });
  d = l.addTab(d, saved);
  assert.equal(d.tabs.length, 2);
  assert.equal(l.projectId(l.currentTab(d)), "a");
  assert.equal(l.currentTab(d).panes.length, 2);
  d = l.select(d, b);
  d = l.addTab(d, l.newPane({ projectId: "a", sessionId: "saved" }));
  assert.equal(l.focusedPane(l.currentTab(d)).id, saved.id);
  assert.equal(l.currentTab(d).panes.length, 2);
});
test("Command-W closes a session panel then project tab, preserving other project layout", () => {
  let d = l.split(opened());
  const a = d.active;
  d = l.openProject(d, "b");
  const b = d.active;
  d = l.select(d, a);
  d = l.closePane(d);
  assert.equal(d.active, a);
  assert.equal(l.currentTab(d).panes.length, 1);
  d = l.closePane(d);
  assert.equal(d.active, b);
  assert.equal(d.tabs.length, 1);
  d = l.closePane(d);
  assert.equal(l.projectId(l.currentTab(d)), undefined);
});
test("legacy tabs regroup by project without losing any draft IDs, weights, or active session", () => {
  const a = l.newPane({ projectId: "a", weight: 2 });
  const b = l.newPane({ projectId: "b" });
  const c = l.newPane({ projectId: "a", sessionId: "saved" });
  const old = {
    tabs: [
      { id: "mixed", panes: [a, b], focused: b.id },
      { id: "duplicate", panes: [c], focused: c.id },
    ],
    active: "duplicate",
  };
  const d = l.restore(old);
  assert.equal(d.tabs.length, 2);
  assert.deepEqual(d.tabs.find((t) => l.projectId(t) === "a")!.panes, [a, c]);
  assert.equal(l.focusedPane(l.currentTab(d)).id, c.id);
  assert.equal(d.tabs.find((t) => l.projectId(t) === "b")!.panes[0].id, b.id);
  assert.deepEqual(l.restore(d), d);
  const flat = l.restore({ tabs: [a, b, c], active: b.id, visible: [a.id, b.id] });
  assert.equal(flat.tabs.length, 2);
  assert.equal(l.focusedPane(l.currentTab(flat)).id, b.id);
});
test("migration retains more than six panels and reordering preserves session identity", () => {
  const panes = Array.from({ length: 8 }, () => l.newPane({ projectId: "a" }));
  let d = l.restore({ tabs: panes.map((p) => l.newTab(p)), active: "invalid" });
  const tabs = panes.map((p) => l.newTab(p));
  d = l.restore({ tabs, active: tabs[7].id });
  assert.equal(d.tabs.length, 1);
  assert.equal(l.currentTab(d).panes.length, 8);
  d = l.reorderPane(d, d.active, panes[7].id, -1);
  assert.equal(l.currentTab(d).panes[6].id, panes[7].id);
  assert.equal(l.focusedPane(l.currentTab(d)).id, panes[7].id);
});
test("drop moves the existing panel before or after a target without losing its state", () => {
  let d = l.split(l.split(opened()));
  const [a, b, c] = l.currentTab(d).panes;
  d = l.dropPane(d, d.active, a.id, c.id, true);
  assert.deepEqual(l.currentTab(d).panes, [b, c, a]);
  assert.equal(l.currentTab(d).focused, a.id);
  d = l.dropPane(d, d.active, a.id, b.id, false);
  assert.deepEqual(l.currentTab(d).panes, [a, b, c]);
  assert.deepEqual(l.dropPane(d, d.active, a.id, "outside", false), d);
  assert.deepEqual(l.dropPane(d, d.active, a.id, a.id, true), d);
});
test("visibleDesk hides selected projects from display while keeping full desk intact for unhide", () => {
  const d = l.openProject(opened(), "b", "Project B");
  const tabA = d.tabs.find((t) => l.projectId(t) === "a")!;
  const tabB = d.tabs.find((t) => l.projectId(t) === "b")!;
  assert.equal(d.active, tabB.id);
  const shown = l.visibleDesk(d, new Set(["b"]));
  assert.equal(shown.tabs.length, 1);
  assert.equal(shown.active, tabA.id);
  assert.equal(d.tabs.length, 2);
  assert.equal(d.active, tabB.id);
  const restored = l.visibleDesk(d, new Set());
  assert.equal(restored, d);
  const allHidden = l.visibleDesk(d, new Set(["a", "b"]));
  assert.equal(allHidden.tabs.length, 1);
  assert.equal(l.projectId(l.currentTab(allHidden)), undefined);
});

test("the title of a new pane", (t) => {
  t.after(() => setDisplayLanguage("ko"));
  const run = () => newPane().title;
  setDisplayLanguage("ko");
  assert.deepEqual(run(), "새 대화");
  setDisplayLanguage("en");
  assert.deepEqual(run(), "New chat");
});

test("a new panel starts on the runner connected in the guide and on Claude Code when there is none", (t) => {
  t.after(() => rememberGuideRunner(null));
  rememberGuideRunner(null);
  assert.equal(newPane().provider, "claude");
  assert.equal(
    l.openProject(l.fresh(), "a", "Project A").tabs.at(-1)?.panes[0]?.provider,
    "claude",
  );
  rememberGuideRunner("codex");
  assert.equal(defaultRunner(), "codex");
  assert.equal(newPane().provider, "codex");
  assert.equal(l.openProject(l.fresh(), "a", "Project A").tabs.at(-1)?.panes[0]?.provider, "codex");
  assert.equal(newPane({ provider: "gemini" }).provider, "gemini");
  rememberGuideRunner("not a runner");
  assert.equal(newPane().provider, "claude");
});
