import assert from "node:assert/strict";
import test from "node:test";
import { bundleScreen, countRenders, mountScreen } from "./render-harness.mjs";

const at = (minute) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const session = (p, i) => ({
  id: `s${p}-${i}`,
  projectId: `p${p}`,
  provider: "claude",
  title: `Thread ${p}-${i}`,
  kind: "",
  status: "idle",
  archived: false,
  reviewOnly: false,
  model: null,
  effort: null,
  remoteId: null,
  settingsHistory: [],
  activities: [],
  messages: [],
  updatedAt: at(p * 4 + i),
});
const workspace = () => ({
  projects: Array.from({ length: 10 }, (_, p) => ({
    id: `p${p}`,
    name: `Project ${p}`,
    path: `/fixture/p${p}`,
    org: "personal",
  })),
  sessions: Array.from({ length: 40 }, (_, n) => session(Math.floor(n / 4), n % 4)),
});

async function navigator(t) {
  const code = await bundleScreen(
    {
      ProjectNavigator: "@/components/project-navigator",
      workspaceStore: "@/lib/workspace-store",
    },
    {
      "components/project-nav-row.tsx": countRenders("NavSessionRow"),
      "lib/project-navigation.ts": (
        real,
      ) => `import { projectGroups as group } from ${JSON.stringify(real)};
export * from ${JSON.stringify(real)};
export function projectGroups(projects) {
  const groups = group(projects);
  return {
    roots: groups.roots,
    groupId(id) {
      globalThis.renders.groupId = (globalThis.renders.groupId ?? 0) + 1;
      return groups.groupId(id);
    },
  };
}`,
    },
  );
  const view = mountScreen(code);
  t.after(() => view.close());
  let data = workspace();
  const publish = async (next) => {
    data = next;
    view.screen.workspaceStore.setState({ data, error: "" }, true);
    await view.settle();
  };
  await publish(data);
  await view.render("ProjectNavigator", {
    org: "personal",
    onOpen() {},
    onOpenProject() {},
    onProjects() {},
  });
  const rows = () => view.doc.querySelectorAll(".project-nav-session").length;
  assert.equal(rows(), 40);
  return { view, rows, publish, current: () => data };
}

const replace = (data, id, change) => ({
  ...data,
  sessions: data.sessions.map((s) => (s.id === id ? { ...s, ...change } : s)),
});

test("a new message in one of 40 listed conversations re-renders no other conversation row", async (t) => {
  const { view, rows, publish, current } = await navigator(t);
  view.reset();
  await publish({ ...current(), sessions: [...current().sessions] });
  assert.equal(view.renders.NavSessionRow, 0, "same sessions in a new list");
  const target = current().sessions[13];
  await publish(
    replace(current(), target.id, {
      updatedAt: at(999),
      messages: [{ id: 1, role: "user", text: "hello" }],
    }),
  );
  assert.equal(rows(), 40);
  assert.equal(
    view.doc
      .querySelector(".project-nav-list details:nth-child(4) .project-nav-session")
      .textContent.trim(),
    target.title,
    "the updated conversation moves to the top of its project",
  );
  assert.equal(view.renders.NavSessionRow, 0);
  view.reset();
  await publish(replace(current(), target.id, { status: "running" }));
  assert.equal(view.renders.NavSessionRow, 1, "only the conversation whose status changed");
});

test("typing a project search that keeps every conversation listed re-renders zero rows", async (t) => {
  const { view, rows } = await navigator(t);
  const input = view.doc.querySelector('input[aria-label="프로젝트·대화 검색"]');
  assert.ok(view.renders.groupId > 0, "grouping is observed");
  view.reset();
  for (const value of ["t", "th", "thr", "thre", "threa", "thread"]) await view.type(input, value);
  assert.equal(rows(), 40);
  assert.equal(view.renders.NavSessionRow, 0);
  assert.equal(view.renders.groupId ?? 0, 0, "keystrokes reuse the project grouping");
  await view.type(input, "thread 3-");
  assert.equal(rows(), 4);
  assert.equal(view.renders.NavSessionRow, 0, "remaining rows are kept, not redrawn");
});
