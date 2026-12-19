import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { chromium } from "playwright-core";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import { withQuote } from "../src/lib/reply-quote.ts";
import { sessionStatusLabel } from "../src/lib/session-status.ts";
import { taskRows } from "../src/lib/task-list.ts";
import { activityText, failureReason, progressLine } from "../src/lib/task-now.ts";
import type { Session } from "../src/lib/workspace.ts";

const src = resolve(import.meta.dirname, "../src");
const component = (file: string) => readFileSync(resolve(src, "components", file), "utf8");

test("bot chat keeps task approvals in the timeline and mounts the task button just before the composer", () => {
  const timeline = component("virtual-messages.tsx");
  assert.doesNotMatch(timeline, /BotFlowsLive|BotTaskApprovals/u);
  assert.match(timeline, /<DecisionSlot\s+entry=\{row\.decision\}/u);
  assert.match(component("inline-decisions.tsx"), /taskSessions\(bot, data\.sessions\)/u);
  assert.match(
    component("project-workspace.tsx"),
    /<ConversationStrip\s+[^>]+\/>\s*\)\}\s*<ChatComposer\s+[\s\S]*?work-compose/u,
  );
});

test("the floating task board uses the popover surface and bounded scrolling", async (t) => {
  const browser = await chromium.launch({
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 1000 } });
  await page.setContent(`<div class="bot-tasks-bar"></div><form class="work-compose"></form>
    <div class="composer-drawer" style="--popover: #123456">
      <div style="height: 800px">Task</div>
    </div>`);
  await page.addStyleTag({ content: ":root { --chat-width: 780px; }" });
  for (const name of ["composer-strip.css", "chat-composer.css"]) {
    await page.addStyleTag({ content: component(name) });
  }
  const drawer = page.locator(".composer-drawer");
  const body = await drawer.evaluate((node) => ({
    height: getComputedStyle(node).maxHeight,
    background: getComputedStyle(node).backgroundColor,
    scrolling: getComputedStyle(node).overflowY,
    overflowing: node.scrollHeight > node.clientHeight,
  }));
  assert.deepEqual(body, {
    height: "520px",
    background: "rgb(18, 52, 86)",
    scrolling: "auto",
    overflowing: true,
  });
  await page.setViewportSize({ width: 1000, height: 600 });
  assert.equal(await drawer.evaluate((node) => getComputedStyle(node).maxHeight), "360px");
  assert.equal(
    await page.locator(".bot-tasks-bar").evaluate((node) => getComputedStyle(node).maxWidth),
    "780px",
  );
  assert.deepEqual(
    await page
      .locator(".work-compose")
      .evaluate((node) => [
        getComputedStyle(node).marginTop,
        getComputedStyle(node, "::before").content,
      ]),
    ["0px", "none"],
  );
});

const mocks: Record<string, string> = {
  "@/lib/bots": `
    export const useBotView = () => window.fixture;
    export const useBotViewOfChat = id => id === "chat" ? window.fixture : { sessions: [] };
    export const sessionIndex = rows => new Map(rows.map(row => [row.id, row]));
    export const refreshBots = () => window.refreshed = true;
    export const duration = () => "";
  `,
  "@/lib/workspace": `
    export const nativeWorkspace = true, remoteWorkspace = false;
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
    rows: {
      status: string;
      archived?: boolean;
      interrupted?: boolean;
      approvals?: { id: string; title: string }[];
    }[],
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
    import {BotTasksPopover} from "./components/bot-tasks-popover";
    window.render = () => root.render(<BotTasksPopover sessionId="chat" />);
  `);
  return mount(t, await popover);
}

async function taskMessage(t: TestContext) {
  message ??= bundle(`
    import { ChatBotTasks } from "./components/chat-blocks/bot-tasks";
    window.render = () => root.render(<ChatBotTasks id="bot" sessionId={window.chat ?? "today"} />);
  `);
  return mount(t, await message);
}

test("the button opens the live board despite the stored hide setting and closes on full view", async (t) => {
  const view = await taskButton(t);
  view.render([{ status: "running" }, { status: "queued" }]);
  const trigger = await view.find(
    () => view.doc.querySelector('button[aria-label="task, 진행 1, 대기 1"]'),
    "task counts",
  );
  assert.equal(trigger.title, "task, 진행 1, 대기 1");
  assert.equal(trigger.querySelector(".count-badge").textContent, "2");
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

test("history alone keeps the task button without a badge and large open counts are capped", async (t) => {
  const view = await taskButton(t);
  view.render(Array.from({ length: 101 }, () => ({ status: "queued" })));
  await view.find(
    () => view.doc.querySelector(".count-badge")?.textContent === "99+",
    "large count",
  );
  view.render([{ status: "completed" }]);
  const quiet = await view.find(
    () => view.doc.querySelector('button[aria-label="task, 진행 중인 task 없음"]'),
    "quiet task button",
  );
  assert.ok(!quiet.querySelector(".count-badge"));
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

test("a task message in the bot's own chat leaves approvals to the timeline", async (t) => {
  const view = await taskMessage(t);
  const rows = [{ status: "waiting", approvals: [{ id: "pending", title: "확인 요청" }] }];
  view.w.chat = "chat";
  view.render(rows);
  await view.button("크게 보기");
  assert.match(view.doc.body.textContent, /확인 필요.*1/u);
  assert.equal(view.doc.querySelectorAll(".approval-card").length, 0);
  view.w.chat = "today";
  view.render(rows);
  await view.find(() => view.doc.querySelector(".approval-card"), "approval outside the bot chat");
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

test("a failed task waits for a decision until it is put away", () => {
  const session = (id: string, status: string, archived = false) =>
    ({
      id,
      projectId: "p",
      title: id,
      status,
      archived,
      updatedAt: "2026-01-01T00:00:00Z",
    }) as Session;
  const sessions = [
    session("broken", "failed"),
    session("put away", "failed", true),
    session("finished", "completed"),
  ];
  const info = { createdAt: "2025-01-01T00:00:00Z" };
  const rows = taskRows(
    {
      sessionIds: sessions.map((s) => s.id),
      taskInfo: Object.fromEntries(sessions.map((s) => [s.id, info])),
    },
    sessions,
  );
  assert.deepEqual(
    rows.failed.map((row) => row.id),
    ["broken"],
  );
  assert.deepEqual(rows.done.map((row) => row.id).sort(), ["finished", "put away"]);
});

test("a running task says what it is doing in words, not as a raw command", () => {
  const shown: [string, string, string][] = [
    ["/bin/zsh -lc 'ffmpeg -i a.mp4 b.mp4'", "실행 중", "영상·이미지 처리"],
    ['/bin/zsh -lc "rg -n scene src"', "", "파일 살펴보기"],
    ["Read", '{"file_path":"/work/docs/PLAN.md"}', "파일 읽기 · PLAN.md"],
    ["run_command", '{"command":"pnpm test"}', "테스트 실행"],
    ["파일 변경", "[]", "파일 변경"],
  ];
  for (const [text, detail, expected] of shown) assert.equal(activityText(text, detail), expected);
  const progress = { text: "Read", detail: "{}", steps: 3 };
  assert.equal(progressLine(progress), "파일 읽기");
  assert.equal(
    progressLine({ ...progress, said: "이제 **컷**을 맞춥니다.\n" }),
    "이제 컷을 맞춥니다.",
  );
  assert.equal(
    progressLine({
      ...progress,
      said: "진행 중: [index.html](file:///work/index.html) 수정 — 2단계 -- 완료",
    }),
    "index.html 수정 - 2단계 - 완료",
  );
});

test("bot task drawer uses icon-only collapse toggle, tier badge, and step pill", async (t) => {
  const view = mount(
    t,
    await bundle(`
    import {BotFlowsLive} from "./components/bot-flows-live";
    window.render = () => root.render(<BotFlowsLive sessionId="chat" />);
  `),
  );
  view.render([
    {
      id: "task-1",
      status: "running",
      title: "긴 작업 제목 줄바꿈 확인",
      settingsHistory: [{ event: "tier", tier: "design" }],
    },
  ]);
  await view.button("크게 보기");
  const expand = view.doc.querySelector('button[aria-label="펼치기"]') as HTMLButtonElement | null;
  assert.ok(expand);
  assert.equal(expand.textContent?.trim(), "");
  expand.click();
  const collapse = await view.find(
    () => view.doc.querySelector('button[aria-label="접기"]'),
    "collapse icon toggle",
  );
  assert.ok(collapse);
  assert.equal(collapse.textContent?.trim(), "");
  assert.match(view.doc.body.textContent ?? "", /설계/);
  assert.ok(view.doc.querySelector(".bot-tasklist-count"));
});

test("a failure reason is one plain line", () => {
  assert.equal(failureReason("Runner returned an empty reply."), "답이 비어 있었어요.");
  assert.equal(failureReason("database is locked"), "저장이 잠시 막혀 멈췄어요.");
  assert.equal(failureReason("권한이 없어 **멈췄어요**.\n자세한 기록"), "권한이 없어 멈췄어요.");
  assert.equal(failureReason(""), "실패했어요.");
});

test("replying to a failed task tells the bot which task is meant", () => {
  const quote = {
    messageId: "t1",
    author: "실패한 작업",
    text: "원고 — 답이 비었어요.",
    task: "t1",
  };
  assert.equal(
    withQuote("다시 해줘", quote),
    "> 실패한 작업 (sessionId: t1):\n> 원고 — 답이 비었어요.\n\n다시 해줘",
  );
});

test("a broken-off task reads as interrupted and is handed back to the same conversation once", async (t) => {
  const view = mount(
    t,
    await bundle(`
    import {BotFlowsLive} from "./components/bot-flows-live";
    window.render = () => root.render(<BotFlowsLive sessionId="chat" embedded />);
  `),
  );
  view.render([
    { status: "failed", interrupted: true, projectId: "p" } as never,
    { status: "failed", interrupted: false, projectId: "p" } as never,
  ]);
  const again = await view.button("다시 맡기기");
  const badges = [...view.doc.querySelectorAll(".task-line")].map((row) => row.textContent);
  assert.match(badges.find((text) => text?.includes("Task 0")) ?? "", /중단됨/u);
  assert.match(badges.find((text) => text?.includes("Task 1")) ?? "", /실패/u);
  assert.equal(
    [...view.doc.querySelectorAll("button")].filter((b) => b.textContent === "다시 맡기기").length,
    1,
  );
  again.click();
  await view.find(() => view.w.refreshed === true, "handed back");
  const { name, operation, input } = structuredClone(view.w.answer);
  assert.deepEqual([name, operation], ["bot_control", "run"]);
  assert.deepEqual([input.id, input.sessionId, input.projectId], ["bot", "0", "p"]);
  assert.match(input.prompt, /남은 일만/u);
  assert.ok(input.requestId);
  await view.find(() => again.disabled, "no second hand-back");
});

test("only a broken-off failure is called interrupted", () => {
  const label = (status: string, interrupted: boolean) =>
    sessionStatusLabel({ status, interrupted, settingsHistory: [] } as unknown as Session);
  assert.equal(label("failed", true), "중단됨");
  assert.equal(label("failed", false), "실패");
  assert.equal(label("running", true), "실행 중");
  assert.equal(label("stopped", false), "중단");
});

test("a task started by another task is marked interrupted but cannot be handed back by the bot", () => {
  const session = (id: string) =>
    ({ id, title: id, status: "failed", interrupted: true, updatedAt: "2026-01-01" }) as Session;
  const { failed } = taskRows(
    {
      sessionIds: ["top", "nested"],
      taskInfo: { top: { createdAt: "" }, nested: { createdAt: "", parent: "top" } },
    },
    [session("top"), session("nested")],
  );
  const marks = Object.fromEntries(failed.map((r) => [r.id, [r.interrupted, r.canHandBack]]));
  assert.deepEqual(marks, { top: [true, true], nested: [true, false] });
});
