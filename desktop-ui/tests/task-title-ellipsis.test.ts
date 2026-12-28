import assert from "node:assert/strict";
import test from "node:test";
import { applyStyles, renderComponent } from "../../tests/support/ui.mjs";
import { promptTitle, rowTitle } from "../src/lib/task-list.ts";
import { taskTitle } from "../src/lib/task-title.ts";
import { textFor } from "../src/lib/translation.ts";
import type { Session } from "../src/lib/workspace.ts";

const restriction = "코드 수정·커밋·push·댓글·Slack 발송 금지";
const request = "로그인 토큰 만료 원인을 추적하고 재발 방지책을 정리해 줘";

test("taskTitle keeps the full cleaned Korean and English title", () => {
  const title =
    "로그인 화면의 Session Refresh 오류를 재현하고 브라우저를 다시 열었을 때의 복구 과정을 문서화하기";
  assert.equal(taskTitle(`봇 · ${title} — 참고`), title);
});

test("promptTitle preserves the entire first task sentence", () => {
  const task =
    "모바일과 데스크톱에서 로그인 세션이 만료된 뒤 사용자가 작성 중이던 내용을 잃지 않고 다시 작업을 이어갈 수 있는지 확인해 줘";
  assert.equal(promptTitle(`요청: ${task}. 다음 단계는 나중에 정해 줘.`), task);
});

test("promptTitle skips short limits and long prohibitions before the request", () => {
  assert.equal(promptTitle(`분석만 한다. ${restriction}. ${request}`), request);
  for (const ending of ["하지 마", "하지 않는다", "하지 말 것"]) {
    assert.equal(promptTitle(`검토 결과를 외부 채널에 공유${ending}. ${request}`), request);
  }
});

test("rowTitle recovers the task from the first public user message or supplied prompt", () => {
  const session = {
    title: restriction,
    messages: [
      { role: "user", internal: true, text: "내부 안내 메시지" },
      { role: "user", text: `분석만 한다. ${request}` },
    ],
  } as Session;
  assert.equal(rowTitle(session, textFor("ko")), request);
  assert.equal(
    rowTitle(session, textFor("ko"), "Design the landing page"),
    "Design the landing page",
  );
});

test("rowTitle keeps the entire cleaned restriction if no task is available", () => {
  const title = "코드 수정·커밋·push·댓글·외부 서비스 배포·Slack 메시지 발송 금지";
  const session = { title: `봇 · ${title}.` } as Session;
  assert.equal(rowTitle(session, textFor("ko"), "분석만 한다."), title);
});

test("rowTitle keeps meaningful English and short titles", () => {
  const title = "Design the landing page";
  assert.equal(rowTitle({ title } as Session, textFor("ko"), request), title);
  assert.equal(rowTitle({ title: "검토" } as Session, textFor("ko")), "검토");
});

const taskLine = (t: Parameters<typeof renderComponent>[0]) =>
  renderComponent(t, {
    component: "<TaskLine row={row} all={[row]} sessions={[]} open={false} onToggle={() => {}} />",
    setup: `
      import { TaskLine } from "./components/bot-flows-live";
      const row = { id: "task", state: "done", title: ${JSON.stringify(request)}, depth: 0 };
    `,
  });

test("the task title can shrink inside its grid cell and clamps to two lines", async (t) => {
  const { doc } = await taskLine(t);
  await applyStyles(doc, new URL("../src/components/bot-flows-live.css", import.meta.url));
  function style(selector: string) {
    const element = doc.querySelector(selector);
    assert.ok(element, selector);
    return doc.defaultView.getComputedStyle(element);
  }
  const row = style(".task-line-row");
  assert.equal(row.display, "grid");
  assert.equal(row.gridTemplateColumns, "auto minmax(0, 1fr) auto");
  assert.equal(style(".task-line-text").minWidth, "0px");
  const title = style(".task-line-text b");
  assert.equal(title.display, "-webkit-box");
  assert.equal(title.webkitLineClamp, "2");
  assert.equal(title.overflow, "hidden");
});

test("TaskLine exposes the same full title on hover", async (t) => {
  const { doc } = await taskLine(t);
  const title = doc.querySelector(".task-line-text b");
  assert.equal(title?.textContent, request);
  assert.equal(title?.getAttribute("title"), request);
});

test("a title that starts with a path keeps the file name its particle belongs to", () => {
  const titles: [string, string][] = [
    ["docs/episodes/PLAN_V2.md를 직접 수정해 주세요.", "PLAN_V2.md를 직접 수정해 주세요"],
    ["`demo/light-poc`에서 5초 영상을 제작해 주세요.", "light-poc에서 5초 영상을 제작해 주세요"],
    ["~/work/app/ 폴더의 테스트 고치기", "app 폴더의 테스트 고치기"],
    ["4/5 비율로 다시 렌더하기", "4/5 비율로 다시 렌더하기"],
  ];
  for (const [prompt, title] of titles) assert.equal(promptTitle(prompt), title);
});

test("title cleanup use both languages on an English screen", () => {
  assert.equal(textFor("en")("Task", "작업"), "Task");
  assert.equal(taskTitle("코드 수정 금지, inspect checkout tier:"), "inspect checkout");
  assert.equal(taskTitle("inspect checkout tiered"), "inspect checkout tiered");
});

import { setDisplayLanguage } from "../src/lib/error-text.ts";
for (const language of ["en", "ko"] as const) {
  test(`Task titles ignore instructions and scope in both languages on ${language}`, (ctx) => {
    ctx.after(() => setDisplayLanguage("ko"));
    setDisplayLanguage(language);
    const target = "Refresh the reports";
    for (const input of [
      "저장소: docs\n사용자 요청: 분석: 읽기 전용 ",
      "Repository: docs\nUser request: Analysis: Read only ",
      "Scope (web): docs\nTo-do: Review: ",
      "[Audit only] ",
      "Do not push. Request: ",
      "코드 수정 금지. 요청: ",
      "Request: without asking ",
      "User approval: Implementation: ",
    ])
      assert.equal(promptTitle(input + target), target);
    for (const ordinary of [
      "Repository tools",
      "Someone requested a review",
      "A lonely project",
      "요청서 작성하기",
    ])
      assert.equal(promptTitle(ordinary), ordinary);
  });
}
