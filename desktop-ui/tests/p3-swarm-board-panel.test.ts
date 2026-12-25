import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import { panelCatalog, panelTitle } from "../src/lib/panel-catalog.ts";
import { matchSlash } from "../src/lib/slash-commands.ts";
import { textFor } from "../src/lib/translation.ts";

const projectScope = "alpha:project:repo:thread-a";
const ref = { thread: "thread-a", boardId: "release" };
const incoming = ["m1", "m2"].map((id) => ({
  id,
  boardId: "release",
  author: "peer",
  body: `검토 요청 ${id}`,
  mentions: ["thread-a"],
  artifactPaths: [`out/${id}.txt`],
  createdAt: 1,
}));

async function bundle() {
  const dir = resolve(import.meta.dirname, "..");
  const result = await build({
    stdin: {
      resolveDir: dir,
      loader: "tsx",
      contents: `
   import {createRoot} from "react-dom/client";
   import {flushSync} from "react-dom";
   import {SwarmBoardPanel} from "./src/components/swarm-board-panel";
   document.documentElement.lang="ko";
   const root=createRoot(document.querySelector("#root"));
   window.showPanel = scope=>flushSync(()=>root.render(<SwarmBoardPanel scope={scope}/>));
  `,
    },
    plugins: [
      {
        name: "workspace",
        setup(builder) {
          builder.onResolve({ filter: /^@\/lib\/use-workspace$/ }, () => ({
            path: "workspace",
            namespace: "fixture",
          }));
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
            contents: `
      export const useWorkspaceProjects=()=>({projects:[{id:"repo",name:"Demo",org:"alpha",path:"/fixture/demo"}]});
      export const useOrgSessionRows=(_,row)=>["thread-a","peer"].map(id=>row({id,projectId:"repo",title:id,archived:false})).filter(Boolean);
    `,
          }));
        },
      },
    ],
    alias: { "@": resolve(dir, "src") },
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  return result.outputFiles[0].text;
}
let source: Promise<string> | undefined;
async function fixture(t: TestContext, scope = projectScope) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let unread = [...incoming];
  source ??= bundle();
  const view = mountDesktop(await source, {
    async invoke(name: string, args: Record<string, unknown>) {
      calls.push({ name, args: structuredClone(args) });
      const { thread, boardId, title, taskId, summary, artifacts } = args;
      const task = {
        id: taskId,
        boardId,
        title: "검증",
        claimedBy: null,
        leaseUntil: null,
        summary: null,
        artifacts: [],
        updatedAt: 1,
      };
      switch (name) {
        case "swarm_board_create":
          return { id: boardId, title, orgId: "alpha", repoRoot: "/fixture/demo", createdAt: 1 };
        case "swarm_board_create_task":
          return { ...task, title, status: "open" };
        case "swarm_board_claim_task":
          return { ...task, status: "claimed", claimedBy: thread, leaseUntil: 4102444800 };
        case "swarm_board_complete_task":
          return { ...task, status: "done", summary, artifacts };
        case "swarm_board_post_message":
          return { ...args, id: args.messageId, author: thread, createdAt: 2 };
        case "swarm_board_unread_mentions":
          if (boardId !== "release")
            throw new Error("Swarm board access denied outside its organization or repository.");
          return unread;
        case "swarm_board_ack_mentions": {
          const ids = args.messageIds as string[];
          unread = unread.filter((m) => !ids.includes(m.id));
          return ids.length;
        }
        case "swarm_board_status":
          return {
            board: {
              id: boardId,
              title: "Release",
              orgId: "alpha",
              repoRoot: "/fixture/demo",
              createdAt: 1,
            },
            state: "active",
            projectId: "repo",
            leadThread: String(thread),
            leadBot: null,
            stagingBranch: `team/${String(boardId)}`,
            maxConcurrent: 3,
            maxDepth: 2,
            summary: null,
            members: [],
            quotas: { maxOutbound: 32, maxInFlightPerTarget: 4, myOutbound: 0 },
          };
        default:
          throw new Error(`Unexpected IPC ${name}`);
      }
    },
  });
  t.after(() => view.close());
  const show = (value: string) => view.doc.defaultView.showPanel(value);
  show(scope);
  const args = (name: string) => calls.findLast((c) => c.name === `swarm_board_${name}`)?.args;
  const text = () => view.doc.body.textContent;
  const shows = (label: string) => view.find(() => text().includes(label), label);
  const open = async () => {
    await view.field("보드 ID", "release");
    await view.click("보드 열기");
    await shows("검토 요청 m1");
  };
  return { ...view, show, calls, args, text, shows, open };
}

test("/board opens the registered agent panel", () => {
  assert.equal(matchSlash("/board")?.panel, "swarm");
  assert.equal(matchSlash("/swarm"), undefined);
  assert.deepEqual(panelCatalog.swarm, { agent: true });
  assert.equal(panelTitle(textFor("ko"), "swarm"), "협업 보드");
});

test("create a scoped board, add a task, lease it and report completion with paths", async (t) => {
  const ui = await fixture(t);
  await ui.field("보드 ID", "release");
  await ui.field("보드 이름", "배포 준비");
  await ui.click("보드 만들기");
  await ui.shows("배포 준비");
  assert.deepEqual(ui.args("create"), { ...ref, title: "배포 준비" });
  assert.match(ui.text(), /alpha/);
  assert.match(ui.text(), /\/fixture\/demo/);
  await ui.field("태스크 제목", "검증");
  await ui.click("태스크 추가");
  await ui.shows("검증");
  const taskId = ui.args("create_task")?.taskId;
  assert.match(taskId as string, /^[\w-]{1,64}$/);
  assert.deepEqual(ui.args("create_task"), { ...ref, taskId, title: "검증" });
  await ui.field("점유 시간(초)", "120");
  await ui.click("작업 점유");
  await ui.shows("점유 중");
  assert.deepEqual(ui.args("claim_task"), { ...ref, taskId, leaseSeconds: 120 });
  await ui.field("완료 요약", "테스트 통과");
  await ui.field("완료 결과물 경로", "dist/a.js\n out/b.txt ");
  await ui.click("완료 보고");
  await ui.shows("테스트 통과");
  assert.deepEqual(ui.args("complete_task"), {
    ...ref,
    taskId,
    summary: "테스트 통과",
    artifacts: ["dist/a.js", "out/b.txt"],
  });
  assert.ok(ui.text().includes("out/b.txt"));
  assert.ok(!ui.doc.querySelector('[role="alert"]'));
});

test("open by ID, send a handoff and acknowledge only checked mentions as this thread", async (t) => {
  const ui = await fixture(t);
  await ui.open();
  assert.deepEqual(ui.args("unread_mentions"), ref);
  assert.match(ui.text(), /out\/m1.txt/);
  await ui.field("인계 내용", "@peer 검토 부탁해요 @peer");
  await ui.field("인계 결과물 경로", "reports/check.md");
  await ui.click("메시지 보내기");
  await ui.shows("검토 부탁해요");
  const messageId = ui.args("post_message")?.messageId;
  assert.match(messageId as string, /^[\w-]{1,64}$/);
  assert.deepEqual(ui.args("post_message"), {
    ...ref,
    messageId,
    body: "@peer 검토 부탁해요 @peer",
    mentions: ["peer"],
    artifactPaths: ["reports/check.md"],
  });
  ui.doc.querySelector('[role="checkbox"]').click();
  await ui.click("선택한 멘션 확인");
  await ui.find(() => !ui.text().includes("검토 요청 m1"), "selected mention removed");
  assert.deepEqual(ui.args("ack_mentions"), {
    ...ref,
    mentionHandle: "thread-a",
    messageIds: ["m1"],
  });
  assert.match(ui.text(), /검토 요청 m2/);
});

test("a project can claim a shared task by ID and changing scope clears the board", async (t) => {
  const ui = await fixture(t);
  await ui.open();
  await ui.field("공유 태스크 ID", "task-b");
  await ui.click("ID로 점유");
  await ui.shows("점유 중");
  assert.deepEqual(ui.args("claim_task"), { ...ref, taskId: "task-b", leaseSeconds: 900 });
  ui.show("beta:project:other:thread-b");
  assert.doesNotMatch(ui.text(), /검토 요청|task-b|fixture\/demo/);
});

test("board access errors are visible and non-project scopes cannot invoke IPC", async (t) => {
  const ui = await fixture(t, "alpha:assistant:today:thread-a");
  assert.match(ui.text(), /프로젝트 대화/);
  ui.show("alpha:project:repo:new-pane");
  assert.ok(!ui.doc.querySelector("input"));
  assert.deepEqual(ui.calls, []);
  ui.show(projectScope);
  await ui.field("보드 ID", "foreign");
  await ui.click("보드 열기");
  const alert = await ui.find(() => ui.doc.querySelector('[role="alert"]'), "organization error");
  assert.match(alert.textContent, /조직.*저장소/);
  assert.ok(!ui.text().includes("태스크 추가"));
  assert.deepEqual(
    ui.calls.map((c) => c.name),
    ["swarm_board_unread_mentions"],
  );
});

test("pick another active project conversation to insert its handle without losing the note", async (t) => {
  const ui = await fixture(t);
  await ui.open();
  const note = await ui.field("인계 내용", "결과 확인");
  const picker = ui.doc.querySelector(".swarm-panel details");
  assert.ok(picker);
  picker.querySelector("summary").click();
  const buttons = [...picker.querySelectorAll("button")];
  assert.equal(buttons.length, 1);
  assert.match(buttons[0].textContent, /@peer/);
  buttons[0].click();
  await ui.find(() => note.value === "결과 확인 @peer ", "inserted mention");
  await ui.click("메시지 보내기");
  assert.deepEqual(ui.args("post_message")?.mentions, ["peer"]);
});

test("invalid leases do not call IPC and reopening a known board preserves local task results", async (t) => {
  const ui = await fixture(t);
  await ui.open();
  await ui.field("태스크 제목", "검증");
  await ui.click("태스크 추가");
  await ui.shows("검증");
  await ui.field("점유 시간(초)", "0");
  await ui.click("작업 점유");
  await ui.find(() => ui.doc.querySelector('[role="alert"]'), "invalid lease");
  assert.equal(ui.args("claim_task"), undefined);
  await ui.click("보드 전환");
  await ui.click("release");
  await ui.shows("검증");
  assert.equal(ui.calls.filter((c) => c.name === "swarm_board_unread_mentions").length, 2);
});
