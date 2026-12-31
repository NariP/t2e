import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

type Language = "en" | "ko";
type Words = { text: string[]; labels?: string[] };
type Case = {
  name: string;
  setup: string;
  component: string;
  invoke?: (command: string, args: Record<string, unknown>) => unknown;
  en: Words;
  ko: Words;
};

const approval = JSON.stringify({
  id: "a1",
  kind: "approval",
  title: "Run tests",
  presentation: {
    title: "Run tests",
    reason: "reason",
    task: "Build",
    description: "desc",
    runGrant: "npm test",
    unverified: true,
    targets: [],
    expanded: false,
    blocks: [{ kind: "code", label: "sh", body: "a\nb" }],
  },
});

const cases: Case[] = [
  {
    name: "approval card",
    setup: `import { ApprovalCard } from "./components/approval-card";
      const approval = ${approval};`,
    component: "<ApprovalCard approval={approval} onAnswer={async () => {}} />",
    en: {
      text: [
        "Deny",
        "Allow once",
        "Allow for this task",
        "Couldn't verify the target",
        "What it does",
        "Details · sh 2 lines",
        "Allowed for this task without asking again: npm test",
      ],
    },
    ko: {
      text: [
        "거절",
        "이번만 허용",
        "이 작업 동안 허용",
        "대상을 확인할 수 없어요",
        "하는 일",
        "자세히 · sh 2줄",
        "이 작업 동안 허용하면 묻지 않음: npm test",
      ],
    },
  },
  {
    name: "line chart",
    setup: `import { ChatChart } from "./components/chat-blocks/chart";
      const chart = { title: "Sales", type: "line", data: [{ label: "a", value: 1 }, { label: "b", value: 3 }] };`,
    component: "<ChatChart chart={chart} />",
    en: {
      text: ["Max 3", "Min 0", "View data", "Item", "Value"],
      labels: ["Sales. See each value in the data table below."],
    },
    ko: {
      text: ["최대 3", "최소 0", "데이터 보기", "항목", "값"],
      labels: ["Sales. 아래 데이터 표에서 각 값을 확인할 수 있어요."],
    },
  },
  {
    name: "design review card",
    setup: `import { ChatReview } from "./components/chat-blocks/review";
      const review = { verdict: "fix", state: "decide", issues: [{ text: "x", where: "" }], round: 2,
        design: "d", review: "r", title: "", summary: "", model: null };`,
    component: '<ChatReview review={review} sessionId="s" messageId="m" canExecute />',
    invoke: () => null,
    en: {
      text: [
        "Decision needed",
        "Design review · Round 2",
        "Continue with the rest applied",
        "Continue without them this time",
        "Stop here",
        "Open review chat",
        "Open design chat",
      ],
      labels: ["Design review result"],
    },
    ko: {
      text: [
        "결정 필요",
        "설계 점검 · 2차",
        "남은 것도 반영해서 진행",
        "이번엔 빼고 진행",
        "여기서 멈추기",
        "점검 대화 열기",
        "설계 대화 열기",
      ],
      labels: ["설계 점검 결과"],
    },
  },
  {
    name: "git card",
    setup: `import { ChatGit } from "./components/chat-blocks/git";
      const card = { op: "rebase", result: "done", was: { behind: 1 }, state: { branch: "f", base: "main", ahead: 2 } };`,
    component: '<ChatGit card={card} sessionId="s" canExecute />',
    en: {
      text: [
        "Moved 2 commits onto main (1 new commit). Uncommitted changes are kept (autostash).",
        "View in code",
        "After a rebase or amend a normal push is rejected.",
      ],
    },
    ko: {
      text: [
        "commit 2개를 main(새 commit 1개) 위로 옮겼어요. commit 안 한 변경은 그대로예요(autostash).",
        "코드에서 보기",
        "rebase·amend 뒤에는 일반 push가 거절돼요. 그 사이 다른 사람이 push했으면 이 push도 거절돼요.",
      ],
    },
  },
  {
    name: "PR stack card",
    setup: `import { ChatPrStack } from "./components/chat-blocks/pr-stack";
      const card = { branch: "x", root: "main", prs: [{ number: 1, title: "One", head: "a", base: "main",
        state: "OPEN", restackOnto: "dev", ci: "pass" }] };`,
    component: '<ChatPrStack card={card} sessionId="s" canExecute />',
    en: {
      text: [
        "Rebase needed",
        "Base changed",
        "CI passed",
        "Will rebase #1 onto dev and change the PR base to dev. Push uses --force-with-lease.",
        "You can do this in the chat of branch #1.",
        "needs to move to dev",
      ],
    },
    ko: {
      text: [
        "rebase 필요",
        "base 바뀜",
        "CI 통과",
        "#1를 dev 위로 rebase하고 PR base를 dev로 바꿔요. push는 --force-with-lease.",
        "#1 브랜치의 대화에서 할 수 있어요.",
        "dev 으로 옮겨야 함",
      ],
    },
  },
  {
    name: "workflow parts",
    setup: `import { CodeFold, StepNote } from "./components/chat-blocks/workflow-parts";
      import { Approvals } from "./components/chat-blocks/workflow-panels";
      const rows = [{ id: "1", review: { title: "Write" } }, { id: "2", review: { title: "Send" } }];`,
    component: `<section>
        <CodeFold title="Log" source={"a\\nb"} />
        <StepNote name="fetch" item={{ id: "i", uncertain: true }} test={false} disabled={false} resolve={() => {}} />
        <Approvals rows={rows} disabled={false} approve={() => {}} />
      </section>`,
    en: {
      text: [
        "Log · 2 lines",
        "fetch · No response came back. Check whether it worked",
        "It worked",
        "Do it again",
        "Approve all 2",
      ],
    },
    ko: {
      text: [
        "Log · 2줄",
        "fetch · 응답을 받지 못했어요. 됐는지 봐 주세요",
        "됐어요",
        "다시 하기",
        "2개 모두 승인",
      ],
    },
  },
  {
    name: "shared controls",
    setup: `import { DatePicker } from "./components/ui/date-picker";
      import { CheckMark } from "./components/ui/checkbox";
      import { ErrorLine } from "./components/ui/error-line";
      import { SessionGitLine } from "./components/session-git-line";
      import { ReplyChip } from "./components/reply-quote";
      const git = { repo: "t2e", branch: "f", base: "main", behind: 0, ahead: 1, changed: 2 };`,
    component: `<section>
        <DatePicker label="Due" value="2026-03-05" onChange={() => {}} />
        <CheckMark checked />
        <ErrorLine error={new Error("boom")} onRetry={() => {}} />
        <SessionGitLine git={git} link={false} />
        <ReplyChip sessionId="s" quote={{ messageId: "m", author: "Ann", text: "hi" }} />
      </section>`,
    en: {
      text: ["March 5, 2026", "Try again", "2 changed", "Replying to Ann"],
      labels: ["Done", "Git status", "Cancel reply"],
    },
    ko: {
      text: ["2026년 3월 5일", "다시 시도", "변경 2", "Ann에게 답글"],
      labels: ["완료", "git 상태", "답글 취소"],
    },
  },
  {
    name: "storage cleanup card",
    setup: 'import { ChatStorage } from "./components/chat-blocks/storage";',
    component: '<ChatStorage ticket="k" sessionId="s" canExecute />',
    invoke: (command) =>
      command === "storage_review"
        ? { items: [{ id: "cache/x", bytes: 1000, busy: false }], expires: 0 }
        : null,
    en: {
      text: [
        "Storage cleanup",
        "Waiting for approval",
        "Attachments other chats share",
        "Clean up",
      ],
    },
    ko: {
      text: [
        "저장 공간 정리",
        "승인 대기",
        "다른 대화가 함께 쓰는 첨부와 사용 중인 파일은 남겨요.",
        "정리",
      ],
    },
  },
  {
    name: "dev servers",
    setup: 'import { SessionServers } from "./components/session-servers";',
    component: '<SessionServers sessionId="s" active canExecute />',
    invoke: (command) =>
      command === "dev_servers"
        ? [
            {
              id: "1",
              label: "web",
              cwd: "/a/b",
              status: "running",
              ports: [],
              startedAt: "2026-01-01",
            },
          ]
        : null,
    en: { text: ["1 dev server running", "a/b · Running", "Preparing port"], labels: ["Stop web"] },
    ko: {
      text: ["개발 서버 1개 실행 중", "a/b · 실행 중", "포트 준비 중"],
      labels: ["web 종료"],
    },
  },
];

async function render(t: TestContext, item: Case, language: Language) {
  const view = await renderComponent(t, {
    setup: item.setup,
    component: item.component,
    invoke: item.invoke ?? (() => null),
    language,
  });
  const words = item[language];
  const body = () => view.doc.body.textContent ?? "";
  await view.find(() => words.text.every((word) => body().includes(word)), item.name);
  return { view, body: body(), words };
}

for (const item of cases)
  for (const language of ["en", "ko"] as const)
    test(`the ${item.name} speaks the display language (${language})`, async (t) => {
      const { view, body, words } = await render(t, item, language);
      for (const word of words.text) assert.ok(body.includes(word), word);
      const labels = [...view.doc.querySelectorAll("[aria-label]")].map((node) =>
        node.getAttribute("aria-label"),
      );
      for (const label of words.labels ?? []) assert.ok(labels.includes(label), label);
    });

for (const language of ["en", "ko"] as const)
  test(`review replies use the display language (${language})`, async (t) => {
    const legacy = "이 설계는 여기서 멈춰 줘. 구현은 맡기지 마. (설계 작업 d42)";
    const decisions = ["apply_rest", "omit_rest", "without_review", "stop"];
    const messages = decisions.map((decision) => {
      const payload = JSON.stringify({ design: "d42", decision });
      return `\`\`\`t2e-review-decision\n${payload}\n\`\`\``;
    });
    const view = await renderComponent(t, {
      setup: `import { ChatMarkdown } from "./components/chat-blocks/markdown";
        const messages = ${JSON.stringify([...messages, legacy])};`,
      component:
        '<div>{messages.map(text => <section key={text}><ChatMarkdown text={text} projectId="p" assistant={false} canExecute /></section>)}</div>',
      language,
      invoke: () => null,
    });
    const lines = [...view.doc.querySelectorAll("section")].map((node) => node.textContent);
    assert.equal(lines[4], legacy);
    assert.deepEqual(
      lines.slice(0, 4),
      language === "en"
        ? [
            "Apply the remaining review points and delegate implementation. (Design task d42)",
            "Leave out the remaining review points this time and delegate implementation as designed. (Design task d42)",
            "Skip the review this time and delegate implementation based on the completed design. (Design task d42)",
            "Stop here. Do not delegate implementation. (Design task d42)",
          ]
        : [
            "설계 점검에서 남은 것도 반영해서 구현을 맡겨 줘. (설계 작업 d42)",
            "설계 점검에서 남은 것은 이번엔 빼고 설계대로 구현을 맡겨 줘. (설계 작업 d42)",
            "이번 설계는 점검 없이 진행해 줘. 완성된 설계에 따라 구현을 맡겨 줘. (설계 작업 d42)",
            legacy,
          ],
    );
  });

test("plan progress stays out of the chat card registry", () => {
  assert.doesNotMatch(
    readFileSync(new URL("../src/components/chat-blocks/cards.tsx", import.meta.url), "utf8"),
    /t2e-plan|ChatPlan/u,
  );
});
