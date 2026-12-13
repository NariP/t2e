import assert from "node:assert/strict";
import test from "node:test";
import { bundleScreen, countRenders, mountScreen } from "./render-harness.mjs";

const height = 400;
const at = "2026-01-01T00:00:00Z";
const long = "긴".repeat(10000);
const samples = [long, "```mermaid\ngraph LR\nA-->B\n```", "```js\nconst alpha = 1\n```"];
const messages = Array.from({ length: 3500 }, (_, i) => ({
  id: i + 1,
  role: i % 2 ? "assistant" : "user",
  text: samples[i % 20] ?? `Update ${i}`,
  at,
}));

test("3,500 mixed messages keep a bounded window and isolate scrolling and edits", async (t) => {
  assert.equal(Buffer.byteLength(long), 30000);
  const counters = {
    "components/project-nav-row.tsx": "NavSessionRow",
    "components/context-indicator.tsx": "CompactionNotice",
    "components/ui/input.tsx": "Textarea",
    "components/virtual-messages.tsx": "VirtualMessages",
  };
  const stubs = Object.fromEntries(
    Object.entries(counters).map(([file, name]) => [
      file,
      (real) => `export * from ${JSON.stringify(real)};\n${countRenders(name)(real)}`,
    ]),
  );
  stubs["components/chat-blocks/markdown.tsx"] = (real) => `
    import {ChatMarkdown as Real} from ${JSON.stringify(real)};
    export * from ${JSON.stringify(real)};
    export function ChatMarkdown(props) {
      const key="row-"+props.messageId;
      globalThis.renders[key]=(globalThis.renders[key]??0)+1;
      return Real(props);
    }`;
  const view = mountScreen(
    await bundleScreen(
      {
        ProjectWorkspace: "@/components/project-workspace",
        ProjectNavigator: "@/components/project-navigator",
        workspaceStore: "@/lib/workspace-store",
      },
      stubs,
    ),
    { height },
  );
  t.after(() => view.close());
  const s = view.screen;
  Object.defineProperty(view.window.HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get() {
      return this.classList.contains("virtual-message") ? 180 : height;
    },
  });
  const project = { id: "alpha", org: "personal", name: "alpha-web", path: "/fixture/alpha" };
  const session = {
    id: "long",
    projectId: project.id,
    title: "Long thread",
    provider: "codex",
    kind: "",
    status: "idle",
    archived: false,
    reviewOnly: false,
    model: null,
    effort: null,
    remoteId: null,
    settingsHistory: [],
    activities: [],
    approvals: [],
    followUps: [],
    updatedAt: at,
    messages,
  };
  s.workspaceStore.setState(
    { data: { projects: [project], sessions: [session] }, error: "" },
    true,
  );
  s.Host = () =>
    s.createElement(
      "div",
      null,
      s.createElement(s.ProjectNavigator, {
        org: project.org,
        onOpen() {},
        onOpenProject() {},
        onProjects() {},
      }),
      s.createElement(s.ProjectWorkspace, {
        org: project.org,
        seed: { projectId: project.id, sessionId: session.id, provider: session.provider },
      }),
    );
  await view.render("Host", {});
  const frame = () => new Promise((resolve) => view.window.requestAnimationFrame(resolve));
  await frame();
  await view.settle();
  const scroller = view.doc.querySelector(".work-transcript");
  const field = view.doc.querySelector('textarea[aria-label="프로젝트 작업 요청"]');
  const rows = () =>
    new Map(
      [...view.doc.querySelectorAll(".virtual-message")].map((el) => [
        Number(el.dataset.index) + 1,
        el,
      ]),
    );
  const bound = Math.ceil(height / 180) + 1 + 2 * 3;
  const initial = rows();
  assert.ok(initial.size > 0 && initial.size <= bound, `${initial.size} initial rows`);
  for (const name of Object.values(counters)) assert.ok(view.renders[name] > 0, name);
  for (const id of initial.keys()) assert.ok(view.renders[`row-${id}`] > 0, `row ${id}`);
  let previous = initial;
  let max = initial.size;
  for (const index of [1740, 1742, 3496]) {
    view.reset();
    scroller.scrollTop = index * 180;
    scroller.dispatchEvent(new view.window.Event("scroll"));
    await frame();
    await view.settle();
    const current = rows();
    assert.ok(current.has(index + 1), `target ${index} missing from ${[...current.keys()]}`);
    assert.ok(current.size <= bound, `${current.size} rows at ${index}`);
    max = Math.max(max, current.size);
    for (const [id, el] of previous) {
      assert.equal(view.renders[`row-${id}`], 0, `row ${id} redrawn on scroll`);
      if (current.has(id)) assert.equal(current.get(id), el);
    }
    assert.ok([...current.keys()].some((id) => !previous.has(id)));
    for (const key of ["NavSessionRow", "CompactionNotice"])
      assert.equal(view.renders[key], 0, key);
    previous = current;
  }
  view.reset();
  for (const value of ["확", "확인", "확인 요청"]) {
    await view.type(field, value);
    assert.equal(field.value, value);
  }
  assert.ok(view.renders.Textarea > 0);
  for (const [key, n] of Object.entries(view.renders))
    if (key !== "Textarea") assert.equal(n, 0, key);
  for (const [id, el] of previous) assert.equal(rows().get(id), el);
  t.diagnostic(`${initial.size} initial rows, peak ${max}/${bound}, zero unrelated renders`);
});
