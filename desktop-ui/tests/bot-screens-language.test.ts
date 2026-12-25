import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { renderComponent, waitFor } from "../../tests/support/ui.mjs";

type Language = "en" | "ko";

const gate = {
  id: "g1",
  project: "Site",
  phase: "design",
  risk: "merge",
  design: true,
  text: "Ship the page",
  recommendation: "Split it",
};

async function screens(t: TestContext, language: Language) {
  const view = await renderComponent(t, {
    language,
    setup: `
      import { BotNextApproval } from "./components/bot-next-approval";
      import { BotHowTo } from "./components/bots-panel";
      import { BotMemoryReset } from "./components/bot-memory-reset";
      import { BotWorkLog } from "./components/bot-work-log";
      import { BotPermissionsFields } from "./components/bot-permissions-fields";
      import { SoulDiffCard } from "./components/bot-settings";
      import { BeforeAfterVerificationCard } from "./components/suggestions-panel";
      import { SwarmBoardPanel } from "./components/swarm-board-panel";
      import { TaskOutcomeCard } from "./components/task-outcome-card";
      import { TaskResults } from "./components/task-results";
      const bot = { id: "b1", status: "active", next: [${JSON.stringify(gate)}] };
      const load = async () => ({ entries: [], nextBefore: null });
      const outcome = {
        status: "completed",
        summary: "Checked",
        basis: "logs",
        evidenceKind: "direct",
        counts: { found: 3, included: 2, excluded: 1 },
        caveats: ["c"],
        remaining: ["r"],
      };
      const reports = [{ child: "c1", title: "Report", status: "done", branch: "feat/x", body: "body" }];
      const proposal = { id: "p1", before: "a", after: "b", reason: "why" };
      const verification = {
        id: "v1",
        title: "Patch",
        before: { successRate: 50, correctionRate: 10, sampleCount: 4 },
        after: { successRate: 60, correctionRate: 5, sampleCount: 6 },
      };
      function Screens() {
        return (
          <>
            <div id="approval"><BotNextApproval bot={bot} canExecute /></div>
            <div id="howto"><BotHowTo /></div>
            <div id="reset"><BotMemoryReset botId="b1" disabled={false} onReset={() => {}} /></div>
            <div id="log"><BotWorkLog botId="b1" load={load} /></div>
            <div id="permissions">
              <BotPermissionsFields
                org="personal"
                projects={[]}
                scope={{ kind: "projects", ids: [] }}
                ask={[]}
                disabled={false}
                onScope={() => {}}
                onAsk={() => {}}
              />
            </div>
            <div id="soul"><SoulDiffCard proposal={proposal} onApprove={() => {}} onReject={() => {}} /></div>
            <div id="verify"><BeforeAfterVerificationCard data={verification} onApprove={() => {}} onDismiss={() => {}} /></div>
            <div id="board"><SwarmBoardPanel scope="personal:project:none:none" /></div>
            <div id="outcome"><TaskOutcomeCard outcome={outcome} defaultOpen /></div>
            <div id="results"><TaskResults reports={reports} /></div>
          </>
        );
      }
    `,
    component: "<Screens />",
    invoke: async () => null,
  });
  const doc = view.doc;
  const text = (selector: string) =>
    [...doc.querySelectorAll(selector)].map((node) => node.textContent?.trim() ?? "");
  const attribute = (selector: string, name: string) =>
    doc.querySelector(selector)?.getAttribute(name) ?? "";
  const label = (selector: string) => attribute(selector, "aria-label");
  await waitFor(() => doc.querySelector("#log p"), "work log empty state");
  return { text, label, attribute };
}

const english = {
  approval: [
    "Approve the next task",
    "Site · Design · Merge",
    "Go with all the recommendations?",
    "Recommendation · Split it",
    "Approve and continue",
    "Deny",
  ],
  howto: [
    "Create bot",
    "In Today or a project chat, say “Create a bot to take on this work.” T2E shows a bot proposal card.",
    "On the proposal card, check the name, responsibility and scope, then press “Create bot”.",
  ],
  reset: [
    "Preview smart cleanup",
    "Preview blank reset",
    "Reread the project's AGENTS and CLAUDE rules",
    "Keep SOUL on a blank reset too",
  ],
  log: ["Search the work journal", "Find by title or content", "No work journal yet."],
  permissions: [
    "Scope",
    "Tasks that can go ahead without asking",
    "This whole organization",
    "Choose projects",
    "No linked projects.",
  ],
  soul: ["SOUL change proposal", "Needs review", "Approve", "Deny"],
  verify: [
    "Patch check: Patch",
    "Check passed",
    "Success rate",
    "Correction rate",
    "Samples",
    "4 → 6",
    "Approve · Apply",
    "Ignore",
  ],
  board: ["Collaboration board", "Open the collaboration board from an active project chat."],
  outcome: [
    "Reported done · Checked",
    "Basis: Checked directly · logs",
    "Counts: Found 3 · Included 2 · Excluded 1",
    "Limits of the check",
    "Remaining work",
  ],
  results: ["Original result · Report · done", "Task branch · feat/x"],
};

const korean = {
  approval: [
    "다음 작업 승인",
    "Site · 설계 · 병합",
    "모두 추천안대로 할까요?",
    "추천안 · Split it",
    "승인하고 진행",
    "거절",
  ],
  howto: [
    "봇 만들기",
    "오늘이나 프로젝트 대화에서 “이 일을 맡을 봇 만들어 줘”라고 말해 보세요. 티투이가 봇 제안 카드를 보여 줘요.",
    "제안 카드에서 이름, 담당 업무, 사용 범위를 확인하고 “봇 만들기”를 눌러 주세요.",
  ],
  reset: [
    "스마트 세척 미리보기",
    "백지 초기화 미리보기",
    "프로젝트 AGENTS·CLAUDE 규칙 다시 읽기",
    "백지 초기화 때도 SOUL 유지",
  ],
  log: ["작업 일지 검색", "제목·내용으로 찾기", "아직 작업 일지가 없어요."],
  permissions: [
    "범위",
    "확인 없이 진행할 수 있는 작업",
    "이 조직 전체",
    "프로젝트 선택",
    "연결한 프로젝트가 없어요.",
  ],
  soul: ["SOUL 변경 제안", "검토 필요", "승인", "거절"],
  verify: [
    "패치 검증: Patch",
    "검증 통과",
    "성공률",
    "수정률",
    "표본 수",
    "4 → 6건",
    "승인 · 적용",
    "무시",
  ],
  board: ["협업 보드", "활성 프로젝트 대화에서 협업 보드를 열어 주세요."],
  outcome: [
    "완료 보고 · Checked",
    "근거: 직접 확인 · logs",
    "집계: 전체 3건 · 포함 2건 · 제외 1건",
    "확인 한계",
    "남은 일",
  ],
  results: ["결과 원문 · Report · done", "작업 브랜치 · feat/x"],
};

for (const [language, words] of [
  ["en", english],
  ["ko", korean],
] as const) {
  test(`bot, task and board screens speak the display language (${language})`, async (t) => {
    const { text, label, attribute } = await screens(t, language);
    assert.deepEqual(
      [
        label("#approval section"),
        ...text("#approval header, #approval h4"),
        text("#approval p")[1],
        ...text("#approval button"),
      ],
      words.approval,
    );
    assert.deepEqual(text("#howto h3, #howto li"), words.howto);
    assert.deepEqual(text("#reset button:not([role]), #reset label"), words.reset);
    assert.deepEqual(
      [label("#log input"), attribute("#log input", "placeholder"), ...text("#log p")],
      words.log,
    );
    assert.deepEqual(
      [
        ...text("#permissions legend"),
        ...text("#permissions .ui-radio, #permissions > fieldset > div > small"),
      ],
      words.permissions,
    );
    assert.deepEqual(
      [label("#soul section"), ...text("#soul .status-badge, #soul button")],
      words.soul,
    );
    assert.deepEqual(
      [
        label("#verify section"),
        ...text("#verify .status-badge, #verify .before-after-metric span"),
        text("#verify .before-after-metric strong")[2],
        ...text("#verify button"),
      ],
      words.verify,
    );
    assert.deepEqual(text("#board h2, #board p"), words.board);
    assert.deepEqual(text("#outcome summary, #outcome p, #outcome strong"), words.outcome);
    assert.deepEqual(text("#results summary, #results p"), words.results);
  });
}
