import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { build } from "esbuild";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";

const src = resolve(import.meta.dirname, "../src");
const component = (file: string) => readFileSync(resolve(src, "components", file), "utf8");

test("bot chat keeps approvals in the timeline and mounts the task button just before the composer", () => {
  const timeline = component("virtual-messages.tsx");
  assert.doesNotMatch(timeline, /BotFlowsLive/u);
  assert.match(
    timeline,
    /session.kind === "bot-chat" && \(\s*<BotTaskApprovals sessionId=\{session.id\} canExecute=\{canExecute\}/u,
  );
  assert.match(
    component("project-workspace.tsx"),
    /session\?\.kind === "bot-chat" && \(?\s*<BotTasksPopover sessionId=\{session.id\} \/>\s*\)?\}\s*<ChatComposer\s+[\s\S]*?work-compose/u,
  );
});

test("the floating task board uses the popover surface and bounded scrolling", () => {
  const css = component("composer-strip.css");
  const panel = css.match(/\.composer-drawer\s*\{([^}]*)\}/u)?.[1];
  assert.ok(panel);
  assert.match(css, /\.bot-tasks-bar \+ \.work-compose\s*\{[^}]*margin-top:\s*0;/u);
  assert.match(css, /\.bot-tasks-bar \+ \.work-compose::before\s*\{[^}]*content:\s*none;/u);
  assert.match(panel, /background:\s*var\(--popover\);/u);
  assert.match(panel, /max-height:\s*min\(60vh, 520px\);/u);
  assert.match(panel, /overflow-y:\s*auto;/u);
  assert.match(css, /\.bot-tasks-bar\s*\{[^}]*max-width:\s*780px;/u);
});

const mocks: Record<string, string> = {
  "@/lib/bots": `
    export const useBotView = () => window.fixture;
    export const useBotViewOfChat = useBotView;
    export const sessionIndex = rows => new Map(rows.map(row => [row.id, row]));
    export const refreshBots = () => window.refreshed = true;
    export const duration = () => "";
  `,
  "@/lib/workspace": `
    export const nativeWorkspace = true;
    export const call = async (name, args) => window.answer = { name, ...args };
  `,
  "@/lib/capture-records": "export const openCaptureSource = () => {};",
  "@/lib/task-panel": "export const showTaskPanel = target => window.target = target.botId;",
  "./bot-task-board": "export const TaskModelChip = () => null;",
  "../bot-avatar":
    "export const normalizeAvatar = () => null; export const BotAvatar = () => <canvas />;",
  "./workbench": "export const useWorkbench = () => ({open: id => window.panel = id});",
};
mocks["../workbench"] = mocks["./workbench"];

async function bundle(entry: string) {
  const result = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import {createRoot} from "react-dom/client";
        const root = createRoot(document.getElementById("root"));
        ${entry}
      `,
    },
    plugins: [
      {
        name: "bot-fixtures",
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, ({ path }) => {
            if (Object.hasOwn(mocks, path)) return { path, namespace: "fixture" };
          });
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
            resolveDir: src,
            contents: mocks[path],
            loader: "tsx",
          }));
        },
      },
    ],
    alias: { "@": src },
    write: false,
    bundle: true,
    jsx: "automatic",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  return result.outputFiles[0].text;
}

let popover: Promise<string> | undefined;
let message: Promise<string> | undefined;
function mount(t: TestContext, code: string) {
  const view = mountDesktop(code, {}, { storage: { "t2e.bot-flows-hidden": "1" } });
  t.after(() => view.close());
  const w = view.doc.defaultView;
  function render(
    rows: { status: string; archived?: boolean; approvals?: { id: string; title: string }[] }[],
  ) {
    const sessions = rows.map((row, index) => ({
      id: String(index),
      title: `Task ${index}`,
      updatedAt: "2020-01-01",
      ...row,
    }));
    w.fixture = {
      sessions,
      bot: {
        id: "bot",
        name: "모모",
        sessionIds: sessions.map((s) => s.id),
        taskInfo: Object.fromEntries(sessions.map((s) => [s.id, { createdAt: "2020-01-01" }])),
      },
    };
    w.render();
  }
  return { ...view, w, render };
}

async function taskButton(t: TestContext) {
  popover ??= bundle(`
    import {BotTasksPopover, botTasksTriggerLabel} from "./components/bot-tasks-popover";
    window.label = botTasksTriggerLabel;
    window.render = () => root.render(<BotTasksPopover sessionId="chat" />);
  `);
  return mount(t, await popover);
}

async function taskMessage(t: TestContext) {
  message ??= bundle(`
    import { ChatBotTasks } from "./components/chat-blocks/bot-tasks";
    window.render = () => root.render(<ChatBotTasks id="bot" />);
  `);
  return mount(t, await message);
}

test("task labels prioritize open states, then today's completions, then history", async (t) => {
  const { w } = await taskButton(t);
  const counts = { warn: 0, running: 0, waiting: 0, done: 0, today: 0 };
  assert.equal(w.label(counts), "task · 열린 task 없음");
  assert.equal(w.label({ ...counts, done: 7 }), "task · 완료 7");
  assert.equal(w.label({ ...counts, done: 7, today: 2 }), "task · 오늘 완료 2");
  assert.equal(w.label({ ...counts, running: 1 }), "task · 진행 중 1");
  assert.equal(
    w.label({ warn: 3, running: 1, waiting: 2, done: 7, today: 2 }),
    "task · 확인 필요 3 · 진행 중 1 · 대기 2",
  );
});

test("the button opens the live board despite the stored hide setting and closes on full view", async (t) => {
  const view = await taskButton(t);
  view.render([{ status: "running" }, { status: "queued" }]);
  const trigger = await view.button("task · 진행 중 1 · 대기 1");
  assert.ok(trigger.closest(".composer-strip"));
  assert.ok(!view.doc.querySelector(".task-line"));
  trigger.click();
  const board = await view.find(() => view.doc.querySelector(".bot-tasks-popover"), "live board");
  assert.equal(board.querySelectorAll(".task-line").length, 2);
  assert.doesNotMatch(board.textContent, /펼치기|접기/u);
  await view.click("크게 보기");
  await view.find(() => !view.doc.querySelector(".bot-tasks-popover"), "popover closed");
  assert.equal(view.w.panel, "tasks");
  assert.equal(view.w.target, "bot");
});

test("empty and historical boards remain accessible without open tasks", async (t) => {
  const view = await taskButton(t);
  view.render([]);
  await view.click("task · 열린 task 없음");
  await view.button("크게 보기");
  assert.match(view.doc.querySelector(".bot-tasks-popover").textContent, /열린 task가 없어요\./u);
  view.render([{ status: "completed" }]);
  await view.click("완료 1");
  await view.find(() => view.doc.querySelector(".task-line"), "completed task");
});

test("a task message shows one summary, no task rows, and opens the full board", async (t) => {
  const view = await taskMessage(t);
  view.render([{ status: "running" }, { status: "completed" }]);
  await view.button("크게 보기");
  const chip = view.doc.querySelector(".bot-tasks-block");
  assert.equal(chip.querySelectorAll(".task-line, .approval-card").length, 0);
  assert.ok(chip.querySelector("canvas"));
  assert.match(chip.textContent, /모모 · task.*진행.*1.*완료 1/u);
  assert.doesNotMatch(chip.textContent, /개는 크게 보기에서/u);
  await view.click("크게 보기");
  assert.equal(view.w.panel, "tasks");
  assert.equal(view.w.target, "bot");
});

test("task messages keep only pending approvals, including those beyond the old row limit", async (t) => {
  const view = await taskMessage(t);
  const approvals = [{ id: "pending", title: "확인 요청" }];
  view.render([
    ...Array.from({ length: 8 }, () => ({ status: "waiting" })),
    { status: "waiting", archived: true, approvals },
    { status: "waiting", approvals },
  ]);
  await view.button("크게 보기");
  assert.equal(view.doc.querySelectorAll(".approval-card").length, 1);
  await view.click("이번만 허용");
  assert.deepEqual(structuredClone(view.w.answer), {
    name: "answer_work",
    sessionId: "9",
    approvalId: "pending",
    allow: true,
    answers: {},
  });
  assert.equal(view.w.refreshed, true);
  view.render([{ status: "waiting", approvals: [{ id: "reject", title: "다른 요청" }] }]);
  await view.find(() => view.doc.body.textContent.includes("다른 요청"), "next approval");
  await view.click("거절");
  assert.equal(view.w.answer.approvalId, "reject");
  assert.equal(view.w.answer.allow, false);
});

test("embedded task rows ignore the saved collapse preference", async (t) => {
  const view = mount(
    t,
    await bundle(`
    import {BotFlowsLive} from "./components/bot-flows-live";
    window.render = () => root.render(<BotFlowsLive sessionId="chat" embedded />);
  `),
  );
  view.render([{ status: "running" }]);
  await view.button("크게 보기");
  assert.equal(view.doc.querySelectorAll(".task-line").length, 1);
  assert.doesNotMatch(view.doc.body.textContent, /펼치기|접기/u);
});
