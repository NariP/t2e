import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { chromium } from "playwright-core";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import { projectBot, projectTaskSessions } from "../src/lib/project-tasks.ts";
import { withQuote } from "../src/lib/reply-quote.ts";
import { interruptedLabel, sessionStatusLabel } from "../src/lib/session-status.ts";
import {
  type TaskRow,
  dayBucketLabel,
  nowLine,
  rowTitle,
  stateLabel,
  stateOf,
  taskRows,
  trail,
} from "../src/lib/task-list.ts";
import {
  activityText,
  failureReason,
  lastActivityText,
  progressLine,
} from "../src/lib/task-now.ts";
import { type Text, textFor } from "../src/lib/translation.ts";
import type { Session } from "../src/lib/workspace.ts";

const src = resolve(import.meta.dirname, "../src");
const component = (file: string) => readFileSync(resolve(src, "components", file), "utf8");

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
    export const useBotView = (botId,projectId,sessionId) => {window.scope=[botId,projectId,sessionId];return window.fixture};
 export const useSyncedProjects=()=>[{id:"web",name:"Web"}];
    export const useBotViewOfChat = (id,project) => project||id==="chat"?window.fixture:{ sessions: [] };
    export const sessionIndex = rows => new Map(rows.map(row => [row.id, row]));
    export const refreshBots = () => window.refreshed = true;
    export const duration = () => "";
  `,
  "@/lib/workspace": `
    export const nativeWorkspace = true, remoteWorkspace = false;
    export const call = async (name, args) => window.answer = { name, ...args };
  `,
  "@/lib/capture-records": "export const openCaptureSource = () => {};",
  "@/lib/task-panel":
    "export const useTaskPanelTarget=()=>({});export const showTaskPanel = target => window.target = target.botId||target.projectId;",
  "./bot-task-board": "export const TaskModelChip = () => null;",
  "../bot-avatar":
    "export const normalizeAvatar = () => null; export const BotAvatar = () => <canvas />;",
  "./workbench": "export const useWorkbench = () => ({open: id => window.panel = id});",
};
mocks["../workbench"] = mocks["./workbench"];

async function bundle(entry: string, real: string[] = []) {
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
            if (Object.hasOwn(mocks, path) && !real.includes(path))
              return { path, namespace: "fixture" };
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
      projectId?: string;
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
    textFor("ko"),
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
  for (const [text, detail, expected] of shown)
    assert.equal(activityText(textFor("ko"), text, detail), expected);
  const progress = { text: "Read", detail: "{}", steps: 3 };
  assert.equal(progressLine(textFor("ko"), progress), "파일 읽기");
  assert.equal(
    progressLine(textFor("ko"), { ...progress, said: "이제 **컷**을 맞춥니다.\n" }),
    "이제 컷을 맞춥니다.",
  );
  assert.equal(
    progressLine(textFor("ko"), {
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
  assert.equal(
    failureReason(textFor("ko"), "Runner returned an empty reply."),
    "답이 비어 있었어요.",
  );
  assert.equal(failureReason(textFor("ko"), "database is locked"), "저장이 잠시 막혀 멈췄어요.");
  assert.equal(
    failureReason(textFor("ko"), "권한이 없어 **멈췄어요**.\n자세한 기록"),
    "권한이 없어 멈췄어요.",
  );
  assert.equal(failureReason(textFor("ko"), ""), "실패했어요.");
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
    sessionStatusLabel(
      { status, interrupted, settingsHistory: [] } as unknown as Session,
      textFor("ko"),
    );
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
    textFor("ko"),
  );
  const marks = Object.fromEntries(failed.map((r) => [r.id, [r.interrupted, r.canHandBack]]));
  assert.deepEqual(marks, { top: [true, true], nested: [true, false] });
});

const session = (over: Partial<Session>) =>
  ({ id: "s", projectId: "p", title: "Fix login", status: "running", ...over }) as Session;

test("session status labels", () => {
  const run = (t: Text) => {
    const outcome = (status: string, extra = {}) =>
      session({
        status: "completed",
        runId: "r",
        settingsHistory: [
          { event: "task_outcome", runId: "r", outcome: { status, ...extra } },
        ] as never,
      });
    return [
      ...["queued", "sleeping", "running", "waiting", "failed", "stopped", "odd"].map((status) =>
        sessionStatusLabel(session({ status: status as never }), t),
      ),
      sessionStatusLabel(session({ status: "failed", interrupted: true }), t),
      sessionStatusLabel(outcome("incomplete"), t),
      sessionStatusLabel(outcome("needs_input"), t),
      sessionStatusLabel(
        outcome("completed", { source: "agent_report", evidence: ["e"], remaining: [] }),
        t,
      ),
      sessionStatusLabel(outcome("completed"), t),
      interruptedLabel(t),
    ];
  };
  assert.deepEqual(run(textFor("ko")), [
    "대기 중",
    "기다리는 중",
    "실행 중",
    "확인 필요",
    "실패",
    "중단",
    "odd",
    "중단됨",
    "미완료",
    "확인 필요",
    "완료 보고",
    "응답 종료 · 완료 미확인",
    "중단됨",
  ]);
  assert.deepEqual(run(textFor("en")), [
    "Waiting",
    "Waiting to continue",
    "Running",
    "Needs attention",
    "Failed",
    "Stopped",
    "odd",
    "Interrupted",
    "Incomplete",
    "Needs attention",
    "Reported done",
    "Reply ended · not confirmed done",
    "Interrupted",
  ]);
});

test("task states, day groups and what a task is doing", () => {
  const run = (t: Text) => [
    (["warn", "analyze", "review", "run", "fix", "wait", "fail", "stopped", "done"] as const).map(
      (s) => stateLabel(t, s),
    ),
    (["today", "yesterday", "week", "earlier"] as const).map((d) => dayBucketLabel(t, d)),
    nowLine(session({ approvals: [{ kind: "loginCode" }] as never }), t),
    nowLine(session({ approvals: [{ kind: "command", title: "Push" }] as never }), t),
    nowLine(session({ approvals: [{ kind: "command" }] as never }), t),
    nowLine(session({ status: "failed" }), t),
    nowLine(session({ status: "completed" }), t),
    nowLine(session({ status: "sleeping" }), t),
    nowLine(session({ status: "queued" }), t),
    nowLine(session({ activities: [] }), t),
    rowTitle(session({ title: "[]", messages: [] }), t),
  ];
  assert.deepEqual(run(textFor("ko")), [
    ["확인 필요", "분석 중", "점검 중", "진행 중", "수정 중", "대기", "실패", "중단됨", "완료"],
    ["오늘", "어제", "이번 주", "이전"],
    "입력 기다림",
    "확인 요청: Push",
    "확인 요청: 승인이 필요해요",
    "실패했어요.",
    "끝났어요. 결과는 봇이 보고해요.",
    "기다리던 일이 끝나면 이어서 해요",
    "차례를 기다리는 중",
    "시작하는 중",
    "작업",
  ]);
  assert.deepEqual(run(textFor("en")), [
    [
      "Needs attention",
      "Analyzing",
      "Reviewing",
      "In progress",
      "Fixing",
      "Waiting",
      "Failed",
      "Stopped",
      "Done",
    ],
    ["Today", "Yesterday", "This week", "Earlier"],
    "Waiting for input",
    "Review requested: Push",
    "Review requested: Approval needed",
    "It failed.",
    "Done. The bot reports the result.",
    "Continues when the work it waits for ends",
    "Waiting for its turn",
    "Starting…",
    "Task",
  ]);
});

test("planned steps and a reviewed design in the task trail", () => {
  const run = (t: Text) => {
    const sessions = [
      session({ id: "d", status: "completed", updatedAt: "2" }),
      session({ id: "r", status: "running", updatedAt: "3" }),
    ];
    const rows = taskRows(
      {
        sessionIds: ["d", "r"],
        taskInfo: {
          d: { createdAt: "1", tier: "design" },
          r: { createdAt: "2", tier: "review", parent: "d" },
        },
        plans: [
          {
            id: "p",
            steps: [
              { id: "one", title: "Draft", after: [], sessionId: "d" },
              { id: "two", title: "Ship", after: ["one"] },
              { id: "three", title: "Tell", after: [] },
            ],
          },
        ] as never,
      },
      sessions,
      t,
    );
    const all: TaskRow[] = [...rows.open, ...rows.done];
    const review = all.find((row) => row.id === "r");
    const ship = all.find((row) => row.id === "plan:p:two");
    return [review?.stage, ship?.stage, ship?.now, review && trail(review, all, t)];
  };
  assert.deepEqual(run(textFor("ko")), [
    "설계 점검",
    "Draft 끝나면 시작",
    "앞 task(Draft)가 끝나면 시작해요.",
    "설계 ✓ → 점검 ◐",
  ]);
  assert.deepEqual(run(textFor("en")), [
    "Design review",
    "Starts after Draft",
    "Starts when the earlier task (Draft) ends.",
    "Design ✓ → Review ◐",
  ]);
});

test("a running task described in words", () => {
  const run = (t: Text) => [
    activityText(t, "/bin/zsh -lc 'pnpm test'"),
    activityText(t, "/bin/zsh -lc 'echo hi'"),
    activityText(t, "Read", '{"file_path":"/w/PLAN.md"}'),
    activityText(t, "WebSearch"),
    activityText(t, "T2E · journal_save"),
    activityText(t, "call_mcp_tool", '{"action":"todo_update"}'),
    activityText(t, "mcp__t2e__t2e", '{"action":"task_result"}'),
    activityText(t, "mcp__t2e__task_result", '{"status":"completed"}'),
    lastActivityText(t, [
      { text: "Read", detail: "{}" },
      { text: "mcp__t2e__code_map", detail: "{}" },
    ]),
    lastActivityText(t, []),
    activityText(t, "Bash", '{"command":"git status"}'),
    progressLine(t, { text: "TodoWrite", steps: 1 }),
    failureReason(t, "empty reply"),
    failureReason(t, "database is locked"),
    failureReason(t, "Run was interrupted"),
    failureReason(t, ""),
  ];
  assert.deepEqual(run(textFor("ko")), [
    "테스트 실행",
    "명령 실행",
    "파일 읽기 · PLAN.md",
    "웹 검색",
    "티투이 도구 journal_save",
    "티투이 도구 · todo_update",
    "티투이 도구 · task_result",
    "티투이 도구 · task_result",
    "티투이 도구 · code_map",
    "",
    "변경 내용 확인",
    "할 일 정리",
    "답이 비어 있었어요.",
    "저장이 잠시 막혀 멈췄어요.",
    "실행이 중간에 끊겼어요.",
    "실패했어요.",
  ]);
  assert.deepEqual(run(textFor("en")), [
    "Run tests",
    "Run a command",
    "Read a file · PLAN.md",
    "Search the web",
    "T2E tool journal_save",
    "T2E tool · todo_update",
    "T2E tool · task_result",
    "T2E tool · task_result",
    "T2E tool · code_map",
    "",
    "Review changes",
    "Update to-dos",
    "The reply was empty.",
    "Saving was briefly blocked, so it stopped.",
    "The run was cut off partway.",
    "It failed.",
  ]);
});

test("Progress prefixes require a separator in both languages", () => {
  for (const lang of ["en", "ko"] as const) {
    for (const input of ["진행중: Build", "진행 중：Build", "In progress: Build"])
      assert.equal(progressLine(textFor(lang), { text: "Read", steps: 1, said: input }), "Build");
    assert.equal(
      progressLine(textFor(lang), { text: "Read", steps: 1, said: "In progress today" }),
      "In progress today",
    );
  }
});

test("plan sections keep parallel feature branches and both waiting reasons", async (t) => {
  const view = mount(
    t,
    await bundle(`
 import {BotFlowsLive} from "./components/bot-flows-live";
 window.render=()=>root.render(<BotFlowsLive sessionId="chat" embedded/>)
 `),
  );
  const group = { planId: "plan", planTitle: "Release", featureBranch: "feat/share" };
  const waiting = { title: "First", branch: "feat/share", awaitingApproval: true };
  const tasks = [
    { status: "completed", ...group },
    { status: "running", ...group },
    { status: "running", ...group, featureBranch: "fix/notes" },
    { status: "queued", ...group, waitingForFeature: waiting },
    { status: "running" },
  ];
  view.render(tasks);
  await view.button("크게 보기");
  await view.find(() => view.doc.querySelector(".bot-tasklist-section"), "plan header");
  assert.equal(view.doc.querySelectorAll(".bot-tasklist-section").length, 1);
  const header = view.doc.querySelector(".bot-tasklist-section");
  assert.match(header?.textContent || "", /계획 · Release.*1\/4 완료/u);
  assert.equal(view.doc.querySelectorAll(".task-line").length, 4);
  assert.match(view.doc.body.textContent, /앞 작업\(First, 확인 대기\)/u);
  const action = view.doc.querySelector(".task-line-row") as HTMLButtonElement;
  action.click();
  await view.button("대화 열기");
  assert.ok(!view.doc.querySelector(".task-line-actions [aria-label='Close']"));
  assert.match(view.doc.body.textContent, /feat\/share/u);
  assert.match(view.doc.body.textContent, /fix\/notes/u);
  assert.doesNotMatch(view.doc.body.textContent, /접힘|Parked/u);
  const queued = tasks[3] as unknown as Session;
  assert.equal(nowLine(queued, textFor("ko")), "앞 작업(First, 확인 대기)이 끝나기를 기다리는 중");
  assert.equal(nowLine(queued, textFor("en")), "Waiting for First (needs approval) to finish");
  const ready = { ...queued, waitingForFeature: { ...waiting, awaitingApproval: false } };
  assert.equal(nowLine(ready, textFor("en")), "Starts in the same folder once First finishes");
  assert.equal(nowLine(ready, textFor("ko")), "First 끝나면 같은 폴더에서 이어서 시작");
});

test("a task that already ended is not shown as waiting for its feature", () => {
  const wait = { title: "First", branch: "feat/share", awaitingApproval: false };
  const state = (status: string) =>
    stateOf({ status, waitingForFeature: wait } as unknown as Session);
  assert.deepEqual(["completed", "failed", "stopped", "queued", "sleeping"].map(state), [
    "done",
    "fail",
    "stopped",
    "wait",
    "wait",
  ]);
});

test("work that ended unfinished, unreported or unchecked stays in the leftover group until it is dropped", async (t) => {
  const done = (extra: object) => stateOf({ status: "completed", ...extra } as unknown as Session);
  const left = (kind: string, items: string[]) => ({
    leftover: { kind, count: items.length, items },
  });
  assert.deepEqual(
    [
      done(left("unfinished", ["a"])),
      done(left("unreported", [])),
      done(left("unchecked", ["a"])),
      done({ settled: { kind: "unfinished", byBot: false, note: "" } }),
      done({}),
      stateOf({ status: "running", ...left("unfinished", ["a"]) } as unknown as Session),
    ],
    ["unfinished", "unreported", "unchecked", "settled", "done", "run"],
  );
  assert.deepEqual(
    (["unfinished", "unreported", "unchecked", "settled"] as const).map((state) => [
      stateLabel(textFor("ko"), state),
      stateLabel(textFor("en"), state),
    ]),
    [
      ["미완료", "Unfinished"],
      ["보고 없음", "No report"],
      ["확인 안 됨", "Not checked"],
      ["그만둠", "Dropped"],
    ],
  );
  const view = mount(
    t,
    await bundle(`
 import {BotFlowsLive} from "./components/bot-flows-live";
 window.render=()=>root.render(<BotFlowsLive sessionId="chat" embedded/>)
 `),
  );
  view.render([
    { status: "running" },
    {
      status: "completed",
      ...left("unfinished", ["숟가락 위치 수정", "팔 관계 개선", "영상 다시 묶기"]),
    },
    { status: "completed", ...left("unreported", []) },
    {
      status: "completed",
      ...left("unchecked", ["390px 화면은 검증하지 않음", "테스트는 실행하지 않음"]),
    },
    { status: "completed", settled: { kind: "unfinished", byBot: true, note: "컷 13은 뺌" } },
    { status: "completed" },
  ] as never);
  const group = (await view.find(
    () => view.doc.querySelector(".bot-tasklist-left"),
    "left group",
  )) as HTMLElement;
  assert.match(view.doc.querySelector(".bot-tasklist-head")?.textContent || "", /남은 일\s*3/u);
  assert.equal(group.querySelectorAll(".task-line").length, 3);
  const text = group.textContent || "";
  for (const expected of [
    /미완료/u,
    /보고 없음/u,
    /확인 안 됨/u,
    /남은 일 3개 · 숟가락 위치 수정 외 2개/u,
    /결과 보고 없이 끝났어요/u,
    /확인 안 된 것 2개 · 390px 화면은 검증하지 않음 외 1개/u,
  ])
    assert.match(text, expected);
  assert.doesNotMatch(text, /그만둠/u);
  const doneFold = [...view.doc.querySelectorAll(".bot-tasklist-fold button")].find((node) =>
    /^완료/u.test(node.textContent || ""),
  ) as HTMLButtonElement;
  doneFold.click();
  const dropped = (await view.find(
    () =>
      [...view.doc.querySelectorAll(".task-line-row")].find((node) =>
        /그만둠/u.test(node.textContent || ""),
      ),
    "dropped row",
  )) as HTMLButtonElement;
  dropped.click();
  await view.find(
    () => view.doc.querySelector(".task-line.is-open .task-line-detail"),
    "dropped row detail",
  );
  const detail = view.doc.querySelector(".task-line.is-open .task-line-detail")?.textContent || "";
  assert.match(detail, /미완료 · 대화에서 그만둠 · 컷 13은 뺌/u);
  assert.doesNotMatch(detail, /지금:/u);
  dropped.click();
  const row = [...group.querySelectorAll(".task-line-row")].find((node) =>
    /Task 1/u.test(node.textContent || ""),
  ) as HTMLButtonElement;
  row.click();
  const stop = await view.button("그만하기");
  assert.match(group.textContent || "", /팔 관계 개선/u);
  stop.click();
  await view.find(() => view.w.answer, "host call");
  assert.deepEqual({ ...view.w.answer }, { name: "manage_session", sessionId: "1", settled: true });
});

test("the task panel follows the conversation it is in, not the last place Full view was pressed", async (t) => {
  const view = mount(
    t,
    await bundle(
      `
 import {TaskPanel} from "./components/task-list/panel";
 import {showTaskPanel} from "@/lib/task-panel";
 window.show=showTaskPanel;
 window.render=()=>root.render(<TaskPanel scope={window.place}/>)
 `,
      ["@/lib/task-panel"],
    ),
  );
  view.w.place = "team:project:web:chat-b";
  view.w.show({ botId: "bot-a", from: "chat-a" });
  view.render([{ status: "running", projectId: "web" }]);
  await view.find(() => view.w.scope, "panel view");
  assert.deepEqual([...view.w.scope], ["", "web", "chat-b"]);
  view.w.show({ botId: "bot-a", from: "chat-b" });
  await view.find(() => view.w.scope[0] === "bot-a", "asked from this conversation");
  assert.deepEqual([...view.w.scope], ["bot-a", undefined, "chat-b"]);
});

test("a project keeps its archived tasks and has its own view even with no task", () => {
  const sessions = [
    { id: "a", projectId: "web", kind: "bot-task", archived: true },
    { id: "b", projectId: "web", kind: "bot-task", archived: false },
    { id: "c", projectId: "web", kind: "chat", archived: false },
    { id: "d", projectId: "other", kind: "bot-task", archived: false },
  ] as unknown as Session[];
  assert.deepEqual(
    projectTaskSessions(sessions, "web").map((s) => s.id),
    ["a", "b"],
  );
  const empty = projectBot({ id: "web", name: "Web" });
  assert.deepEqual(
    [empty.id, empty.name, empty.projectId, empty.sessionIds.length],
    ["web", "Web", "web", 0],
  );
});

test("plans no longer register an inline card", () => {
  assert.doesNotMatch(component("chat-blocks/cards.tsx"), /t2e-plan|ChatPlan/u);
});

test("project conversations offer task next to creation only for live work", async (t) => {
  const view = mount(
    t,
    await bundle(`
 import {BotTasksPopover} from "./components/bot-tasks-popover";
 window.render=()=>root.render(<BotTasksPopover sessionId="project-chat" projectId="web" />)
 `),
  );
  view.render([{ status: "running", projectId: "web" }]);
  const trigger = await view.find(
    () => view.doc.querySelector(".bot-tasks-bar button"),
    "project tasks",
  );
  trigger.click();
  const full = await view.button("크게 보기");
  full.click();
  await view.find(() => view.w.target === "web", "full project task panel");
  view.render([{ status: "completed", projectId: "web" }]);
  await view.find(() => !view.doc.querySelector(".bot-tasks-bar button"), "closed project tasks");
});

test("the project task panel finds plans and branches after restore and on phone", async (t) => {
  const code = await bundle(`
 import {TaskPanel} from "./components/task-list/panel";
 window.render=()=>root.render(<TaskPanel scope="team:project:web:chat"/>)
 `);
  const view = mount(t, code);
  view.render([
    {
      status: "running",
      planId: "p",
      planTitle: "Launch",
      featureBranch: "feat/launch",
      projectId: "web",
    },
    { status: "running", projectId: "web" },
  ]);
  await view.find(() => view.doc.querySelector(".bot-tasklist-section"), "plan group");
  assert.deepEqual([...view.w.scope], ["", "web", "chat"]);
  const input = view.doc.querySelector("input[type=search]") as HTMLInputElement;
  for (const text of ["launch", "feat/launch"]) {
    const w = view.doc.defaultView;
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new w.Event("input", { bubbles: true }));
    await view.find(() => view.doc.querySelectorAll(".task-line").length === 1, "filtered item");
    assert.ok(!view.doc.querySelector(".bot-tasklist-section"));
  }
});
