import assert from "node:assert/strict";
import { test } from "node:test";
import type { FlowStep } from "../src/features/artifacts/author.ts";
import {
  conditionText,
  draftChanges,
  draftRows,
  kindName,
  stepText,
} from "../src/lib/addon-draft.ts";
import {
  lessonSourceLabel,
  logSourceLabel,
  memoryTabs,
  openThreadLabel,
} from "../src/lib/bot-memory.ts";
import { botScopeLabel, groupByOrg } from "../src/lib/bot-org.ts";
import { botColors, botTails } from "../src/lib/bot-spirit.ts";
import { browserLoginOptions } from "../src/lib/browser-login-options.ts";
import { calendarTiming } from "../src/lib/calendar-agenda.ts";
import { codePlaces } from "../src/lib/code-places.ts";
import { confirmStates } from "../src/lib/confirm-ticket.ts";
import { conversationMedia, mediaReference } from "../src/lib/creative-media.ts";
import { outcomeText } from "../src/lib/decision-timeline.ts";
import { evidenceBadge, parseEarlyAnswer, planLabel } from "../src/lib/early-answer.ts";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import { flowPicture } from "../src/lib/flow-diagram.ts";
import { modelLabel, tierLabel, tiers } from "../src/lib/model-tiers.ts";
import { noticeCardDisplay } from "../src/lib/notice-display.ts";
import { openThreadDueMeta, openThreadSourceLabel } from "../src/lib/open-threads.ts";
import { organizationName, setOrganizations } from "../src/lib/orgs.ts";
import { builtinPanelIds, panelTitle } from "../src/lib/panel-catalog.ts";
import { macOnlyNotice, openPhonePanel } from "../src/lib/phone-panels.ts";
import { branchTree } from "../src/lib/plan-view.ts";
import { newPane } from "../src/lib/project-layout.ts";
import { phoneCommands } from "../src/lib/remote-slash.ts";
import { gitConfirmText, prLabel } from "../src/lib/session-git-format.ts";
import { interruptedLabel, sessionStatusLabel } from "../src/lib/session-status.ts";
import { listedSlashCommands } from "../src/lib/slash-commands.ts";
import { storageItemLabel } from "../src/lib/storage.ts";
import {
  type TaskRow,
  dayBucketLabel,
  nowLine,
  rowTitle,
  stateLabel,
  taskRows,
  trail,
} from "../src/lib/task-list.ts";
import { activityText, failureReason, progressLine } from "../src/lib/task-now.ts";
import { type Text, textError, textFor } from "../src/lib/translation.ts";
import type { Session, Workspace } from "../src/lib/workspace.ts";

const en = textFor("en");
const ko = textFor("ko");
type Case = [name: string, run: (t: Text) => unknown, english: unknown, korean: unknown];

function both(cases: Case[]) {
  for (const [name, run, english, korean] of cases)
    test(name, () => {
      assert.deepEqual(run(ko), korean, `${name} in Korean`);
      assert.deepEqual(run(en), english, `${name} in English`);
    });
}

const session = (over: Partial<Session>) =>
  ({ id: "s", projectId: "p", title: "Fix login", status: "running", ...over }) as Session;
const record = (over: object) =>
  ({ id: "d", kind: "command", state: "answered", prompt: "Run it", answer: "", ...over }) as never;
const step = (over: object) => ({ id: "x", ...over }) as FlowStep;

both([
  [
    "bot memory section labels and hints",
    (t) => memoryTabs(t).map((tab) => [tab.label, tab.hint]),
    [
      ["SOUL", "The bot's tone, judgement and way of working."],
      ["Curated Facts", "Project and work facts the bot should remember for a long time."],
      ["Do-Not Rules", "Actions the bot must never take, and the limits it keeps."],
      ["Lessons", "What the bot learned while working. One entry per topic, overwritten."],
      ["Open Threads", "Work still open. Each item clears itself when it ends."],
      ["Other", "Older memory with no section yet. The bot moves it when it edits."],
      [
        "Work journal",
        "A work record kept apart from memory. The bot writes it; here it is read-only.",
      ],
    ],
    [
      ["SOUL", "봇의 말투, 판단 기준, 일하는 성격을 적어요."],
      ["Curated Facts", "봇이 오래 기억해야 할 프로젝트·업무 사실이에요."],
      ["Do-Not Rules", "절대 하지 말아야 할 행동과 경계 규칙을 적어요."],
      ["Lessons", "일하면서 배운 점이에요. 같은 주제는 하나로 덮어써요."],
      ["Open Threads", "지금 남아 있는 일이에요. 끝나면 저절로 사라져요."],
      ["기타", "칸을 정하지 않은 예전 기억이에요. 봇이 고칠 때 옮겨요."],
      ["작업 일지", "기억과 따로 두는 작업 기록이에요. 봇이 남기고 여기서는 읽기만 해요."],
    ],
  ],
  [
    "bot memory sources and open thread kinds",
    (t) => [
      logSourceLabel(t, "migration"),
      logSourceLabel(t, ""),
      logSourceLabel(t, "chat"),
      ...["task", "needsInput", "approval", "question", "other"].map((k) => openThreadLabel(t, k)),
      ...["bot", "feedback", "user", "import"].map((k) => lessonSourceLabel(t, k)),
    ],
    [
      "Moved from older memory",
      "No source",
      "chat",
      "In progress",
      "Needs input",
      "Waiting for approval",
      "Waiting for an answer",
      "Waiting",
      "Bot",
      "Chat reaction",
      "Written by you",
      "import",
    ],
    [
      "예전 기억에서 옮김",
      "출처 없음",
      "chat",
      "진행 중",
      "입력 필요",
      "승인 대기",
      "질문 대기",
      "대기",
      "봇",
      "대화 반응",
      "직접 씀",
      "import",
    ],
  ],
  [
    "organization names and a bot's scope",
    (t) => {
      setOrganizations([{ id: "acme", name: "Acme" }]);
      return [
        organizationName("all", t),
        organizationName("shared", t),
        organizationName("gone", t),
        botScopeLabel({ scope: { kind: "all" }, projectId: "" }, [], t),
        botScopeLabel({ projectId: "missing" }, [], t),
        groupByOrg([{ o: "shared" }], (r) => r.o, t).map((g) => g.label),
      ];
    },
    ["All", "Shared", "Unknown organization", "All projects", "No projects", ["Shared"]],
    ["전체", "공유", "알 수 없는 조직", "전체 프로젝트", "프로젝트 없음", ["공유"]],
  ],
  [
    "bot character tails and colors",
    (t) => [botTails(t).map((x) => x.label), botColors(t).map((x) => x.label)],
    [
      ["Right tail", "Left tail", "Forked tail", "Curled tail", "Feather", "Bobble"],
      ["Pink", "Sky blue", "Deep pink", "Coral", "Violet", "Mint", "Yellow", "Orange"],
    ],
    [
      ["오른쪽 꼬리", "왼쪽 꼬리", "두 갈래", "말린 꼬리", "깃털", "방울"],
      ["분홍", "하늘", "진분홍", "산호", "보라", "민트", "노랑", "주황"],
    ],
  ],
  [
    "the default browser sign-in",
    (t) => {
      setOrganizations([{ id: "acme", name: "Acme" }]);
      return browserLoginOptions([{ org: "acme", spaces: [{ id: "acme", label: "x" }] }], t).map(
        (o) => o.label,
      );
    },
    ["Acme · Default sign-in"],
    ["Acme · 기본 로그인"],
  ],
  [
    "a calendar notice without a time",
    (t) => calendarTiming({ body: "" } as never, t),
    "Check the time",
    "시간 확인 필요",
  ],
  [
    "a chat's own code folder",
    (t) =>
      codePlaces(
        {
          projects: [{ id: "today", name: "Today", org: "all", assistant: true }],
          sessions: [{ id: "day", projectId: "today", title: "Day", kind: "", updatedAt: "4" }],
          bots: [],
        } as unknown as Workspace,
        "today",
        "day",
        t,
      ).places[0]?.label,
    "This chat's folder",
    "이 대화 폴더",
  ],
  [
    "confirm ticket states",
    (t) => Object.values(confirmStates(t)).map((s) => s.label),
    ["Waiting for review", "Running", "Done", "Failed", "Canceled", "Expired"],
    ["확인 대기", "실행 중", "완료", "실패", "취소됨", "만료됨"],
  ],
  [
    "where a piece of media came from",
    (t) =>
      conversationMedia(
        {
          projects: [{ id: "p", org: "acme" }],
          sessions: [
            {
              id: "s",
              projectId: "p",
              title: "Chat",
              messages: [
                {
                  role: "user",
                  text: "",
                  attachments: [{ id: "a", name: "a.png", mime: "image/png" }],
                },
                { role: "assistant", text: "![cut](/work/cut.mp4)" },
              ],
            },
          ],
        } as unknown as Workspace,
        t,
      ).map((item) => item.source),
    ["Shared in a chat", "Chat attachment"],
    ["대화에서 공유", "채팅 첨부"],
  ],
  [
    "decision receipts",
    (t) => [
      outcomeText(record({ state: "expired" }), t),
      outcomeText(record({ answer: "deny" }), t),
      outcomeText(record({ kind: "question", answer: '{"a":"Blue"}' }), t),
      outcomeText(record({ kind: "loginCode", state: "filled" }), t),
      outcomeText(record({ kind: "loginCode", state: "changed" }), t),
      outcomeText(record({ plan: {} }), t),
      outcomeText(record({ answer: "approve_run" }), t),
      outcomeText(record({ answer: "approve" }), t),
    ],
    [
      "Expired",
      "✕ Denied",
      "Answer: Blue",
      "✓ Entered",
      "Input field changed",
      "✓ Plan approved",
      "✓ Ran · allowed for this task",
      "✓ Ran · allowed this once",
    ],
    [
      "만료됨",
      "✕ 거절됨",
      "답변: Blue",
      "✓ 입력됨",
      "입력칸이 바뀜",
      "✓ 계획 승인",
      "✓ 실행됨 · 이 작업 동안 허용",
      "✓ 실행됨 · 이번만 허용",
    ],
  ],
  [
    "an early answer's remaining checks",
    (t) => {
      const block = (planKind: string) =>
        parseEarlyAnswer(
          `먼저 답 · Task\n\`\`\`t2e-early-answer\n${JSON.stringify({ lead: "Lead", plan: "Do it", planKind })}\n\`\`\``,
        );
      const remaining = block("remaining");
      const plain = block("fix");
      return [remaining && planLabel(t, remaining), plain && planLabel(t, plain)];
    },
    ["Still to check", undefined],
    ["남은 확인", undefined],
  ],
  [
    "an early answer's evidence badge, from the code and from stored Korean words",
    (t) =>
      ["direct", "inferred", "직접 확인", "추정", "Hunch"].map((confidence) => {
        const answer = parseEarlyAnswer(
          `Early answer · Task\n\`\`\`t2e-early-answer\n${JSON.stringify({ lead: "Lead", confidence })}\n\`\`\``,
        );
        return answer && evidenceBadge(t, answer);
      }),
    [
      { label: "Checked directly", isDirect: true },
      { label: "Inferred", isDirect: false },
      { label: "Checked directly", isDirect: true },
      { label: "Inferred", isDirect: false },
      { label: "Hunch", isDirect: false },
    ],
    [
      { label: "직접 확인", isDirect: true },
      { label: "추정", isDirect: false },
      { label: "직접 확인", isDirect: true },
      { label: "추정", isDirect: false },
      { label: "Hunch", isDirect: false },
    ],
  ],
  [
    "flow steps and the diagram's fixed words",
    (t) => {
      const loop = step({ repeat: { while: { left: "{{loop.i}}", op: "lt", right: 3 }, max: 1 } });
      return [
        stepText(step({ if: { left: "{{inputs.a}}", op: "contains", right: "b" } }), t),
        stepText(step({ repeat: { while: { left: "n", op: "empty" }, max: 10 } }), t),
        stepText(loop, t),
        stepText(step({ ask: "Name?" }), t),
        stepText(step({ code: { language: "python" } }), t),
        stepText(step({}), t),
        conditionText({ left: "n", op: "gt", right: 2 }, t),
        kindName(t, "addon"),
        kindName(t, "workflow"),
        kindName(t, "script"),
        kindName(t, "connector"),
        flowPicture([step({ if: { left: "a", op: "eq", right: 1 } })], t)
          .source.split("\n")
          .filter((line) => /\(\[|-->\|/.test(line)),
      ];
    },
    [
      "If a contains b",
      "Repeat while n is empty (up to 10 times)",
      "Repeat while i < 3 (up to 1 time)",
      "Ask: Name?",
      "Code (python)",
      "Check",
      "n > 2",
      "Add-on",
      "Workflow",
      "Script",
      undefined,
      ['begin(["Start"])', 'finish(["End"])', "n0 -->|Yes| finish", "n0 -->|No| finish"],
    ],
    [
      "a 에 들어 있음: b 이면",
      "n 비었음 동안 반복 (최대 10번)",
      "i < 3 동안 반복 (최대 1번)",
      "물어보기: Name?",
      "코드 (python)",
      "확인",
      "n > 2",
      "애드온",
      "워크플로",
      "스크립트",
      undefined,
      ['begin(["시작"])', 'finish(["끝"])', "n0 -->|예| finish", "n0 -->|아니요| finish"],
    ],
  ],
  [
    "the rows and changes of an add-on draft",
    (t) => {
      const bundle = (title: string, version: string, files: Record<string, unknown>) =>
        ({
          manifest: {
            kind: "addon",
            name: "List",
            version,
            panels: [{ title }],
            headers: [{ title: "Open", placement: "menu" }],
            scripts: ["run.json"],
            steps: [
              "Read",
              { id: "q", if: { left: "a", op: "eq", right: 1 }, else: [{ id: "z", do: "stop" }] },
            ],
            calls: [{ action: "send" }],
          },
          files,
        }) as never;
      const before = bundle("Home", "1", { "a.js": "x", "b.js": "y" });
      const after = bundle("Start", "2", { "a.js": "z", "c.js": "w" });
      return [
        draftRows(after, t, "en").map((row) => `${row.label}|${row.value}`),
        draftChanges(before, after, t),
      ];
    },
    [
      [
        "Screen|Start",
        "Header|Open (Menu)",
        "Action|run.json",
        "Step 1|Read",
        "Step 2|q · If a = 1",
        "Step 2-else-1|z · stop",
        "Connector actions|send",
      ],
      ["Version: 1 → 2", "Screen changed", "a.js edited", "b.js deleted", "c.js added"],
    ],
    [
      [
        "화면|Start",
        "헤더|Open (메뉴)",
        "동작|run.json",
        "1단계|Read",
        "2단계|q · a = 1 이면",
        "2-아니면-1단계|z · stop",
        "커넥터 동작|send",
      ],
      ["버전: 1 → 2", "화면 변경", "a.js 수정", "b.js 삭제", "c.js 추가"],
    ],
  ],
  [
    "model tiers and the default model",
    (t) => [
      tiers(t).map((tier) => `${tier.label}: ${tier.use}`),
      tierLabel(t, "review"),
      modelLabel("", t),
      modelLabel("default", t),
      modelLabel("claude-opus-5-5", t),
    ],
    [
      [
        "Lead: Bot chat — understand, split up, choose who takes it, judge the result",
        "Design: Structure · root cause · plan → handoff document",
        "Review: Review the design independently before it runs",
        "Build: Change things to the agreed plan · small, clear tasks",
        "Light: Filter notifications · report sentences · naming",
        "Polish: Polish writing — keep the meaning, fix only the sentences",
      ],
      "Review",
      "Default model",
      "Default model",
      "Opus 5.5",
    ],
    [
      [
        "지휘: 봇 대화 — 알아듣고, 나누고, 맡길 곳 정하고, 결과 판단",
        "설계: 구조 잡기 · 원인 분석 · 계획 → 인계 문서",
        "점검: 설계를 실행 전에 독립적으로 점검",
        "실행: 정해진 계획대로 고치기 · 작고 분명한 일",
        "가벼움: 알림 거르기 · 보고 문장 · 이름 짓기",
        "윤문: 글 다듬기 — 뜻은 그대로 두고 문장만 고치기",
      ],
      "점검",
      "기본 모델",
      "기본 모델",
      "Opus 5.5",
    ],
  ],
  [
    "a notice card without its own summary",
    (t) => {
      const notice = {
        id: "n",
        service: "mail",
        title: "Hello",
        body: "Body",
        timestamp: "2026-01-01T00:00:00Z",
      };
      return [
        noticeCardDisplay({ ...notice, classification: { label: "spam" } } as never, t).body,
        noticeCardDisplay({ ...notice, archived: true } as never, t).body,
        noticeCardDisplay(
          { ...notice, summary: { status: "ready", request: "Reply", evidence: "Asked" } } as never,
          t,
        ).body,
        noticeCardDisplay({ ...notice, summary: { status: "failed" } } as never, t).body,
        noticeCardDisplay({ ...notice, summary: { status: "pending" } } as never, t).body,
      ];
    },
    [
      "Ads and spam aren't summarized automatically.",
      "Check archived notifications in the original.",
      "Basis · Asked",
      "Couldn't load the AI summary. Check the original.",
      "Preparing the AI summary…",
    ],
    [
      "광고·스팸은 자동 요약하지 않아요.",
      "보관한 알림은 원문에서 확인해 주세요.",
      "근거 · Asked",
      "AI 요약을 불러오지 못했어요. 원문에서 확인해 주세요.",
      "AI 요약을 준비하고 있어요.",
    ],
  ],
  [
    "open thread sources and due dates",
    (t) => [
      ["journal", "notice", "routine", "mail"].map((k) => openThreadSourceLabel(t, k)),
      (["overdue", "soon", "scheduled"] as const).map((s) => openThreadDueMeta(t, s).label),
    ],
    [
      ["To-do", "Needs a reply", "Reminder", undefined],
      ["Overdue", "Due soon", "Scheduled"],
    ],
    [
      ["할 일", "답장 필요", "리마인더", undefined],
      ["마감 지남", "마감 임박", "예정"],
    ],
  ],
  [
    "panel titles",
    (t) => builtinPanelIds.map((id) => panelTitle(t, id)),
    [
      "Simulator",
      "MCP connections",
      "Deployment dashboard",
      "Terminal",
      "Existing Chrome connection",
      "Gmail 연결",
      "Google 캘린더 연결",
      "Add a key",
      "Import keys and passwords",
      "Move the vault",
      "Figma 로그인",
      "Rename",
      "Resume a chat",
      "Usage",
      "Compact the chat",
      "Remote control",
      "To-do",
      "Journal",
      "Creation status",
      "Browser",
      "Usage",
      "Polish",
      "Tools & skills",
      "Cross-review",
      "Weather",
      "Changed files",
      "Memory",
      "Workflow",
      "Output",
      "Settings",
      "Bot work",
      "task",
      "Collaboration board",
      "Insights",
    ],
    [
      "시뮬레이터",
      "MCP 연결",
      "배포 대시보드",
      "터미널",
      "기존 Chrome 연결",
      "Gmail 연결",
      "Google 캘린더 연결",
      "키 등록",
      "키·비밀번호 가져오기",
      "금고 이전",
      "Figma 로그인",
      "이름 변경",
      "대화 이어하기",
      "사용량",
      "대화 압축",
      "원격 제어",
      "할 일",
      "일지",
      "생성 현황",
      "브라우저",
      "사용량",
      "윤문",
      "도구·스킬",
      "상호 리뷰",
      "날씨",
      "변경 파일",
      "메모리",
      "워크플로우",
      "결과물",
      "설정",
      "봇 일",
      "task",
      "협업 보드",
      "인사이트",
    ],
  ],
  [
    "a panel that only works on the Mac",
    (t) => macOnlyNotice(t, "Terminal"),
    "Terminal · Only on the Mac",
    "Terminal · Mac 전용 기능이에요",
  ],
  [
    "branch plan warnings",
    (t) => {
      const g = (branch: string, base: string, state = "OPEN") => ({
        repo: "r",
        branch,
        mergeInto: base,
        pr: { number: 1, state, base },
        changed: 0,
      });
      const tree = branchTree(
        [g("a", "", "MERGED"), g("b", "a"), g("c", "b"), g("d", "c")] as never,
        t,
      );
      const a = tree[0]?.children[0];
      const b = a?.children[0];
      const c = b?.children[0];
      return [tree[0]?.branch, b?.warnings, c?.warnings];
    },
    [
      "(no target)",
      ["Target branch a is already merged · change the target"],
      ["Branch stacked 3 levels deep"],
    ],
    ["(대상 없음)", ["대상 브랜치 a가 이미 머지됨 · 대상을 바꿔야 해요"], ["3단으로 쌓인 브랜치"]],
  ],
  [
    "phone-only commands",
    (t) =>
      phoneCommands(t)
        .filter((c) => ["archive", "handoff"].includes(c.name))
        .map((c) => [c.label, c.description]),
    [
      ["Archive the chat", "Move this chat to the archive"],
      ["Hand off results", "Send results to another project"],
    ],
    [
      ["대화 보관", "이 대화를 보관함으로 옮기기"],
      ["결과 전달", "다른 프로젝트에 결과 전달"],
    ],
  ],
  [
    "pull request states",
    (t) =>
      [
        { state: "MERGED" },
        { state: "CLOSED" },
        { state: "OPEN", draft: true },
        { state: "OPEN", draft: false },
      ].map((pr) => prLabel({ pr: { number: 7, ...pr } } as never, t)),
    ["PR #7 merged", "PR #7 closed", "PR #7 draft", "PR #7 open"],
    ["PR #7 머지됨", "PR #7 닫힘", "PR #7 초안", "PR #7 열림"],
  ],
  [
    "session status labels",
    (t) => {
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
    },
    [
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
    ],
    [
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
    ],
  ],
  [
    "slash command labels and descriptions",
    (t) => listedSlashCommands(t).map((c) => `${c.name}: ${c.label} — ${c.description}`),
    [
      "simulator: Simulator — Control iOS and Android devices and hand off to an agent",
      "mcp: MCP connections — Check and sign in to Claude Code connections",
      "deployments: Deployment dashboard — GCP·Vercel·Oracle 배포와 서버 상태",
      "terminal: Terminal — Open the project terminal",
      "chrome: Existing Chrome connection — Set up the existing Chrome profile for the project tag",
      "gmail: Gmail 연결 — Google 로그인으로 메일 읽기 연결",
      "key: Add a key — Save a key in the vault without showing it in the chat",
      "rename: Rename — Rename the chat",
      "resume: Resume a chat — Choose a saved chat",
      "status: Usage — Check subscription limits and token usage",
      "compact: Compact the chat — Run the runner's own context compaction",
      "remote-control: Remote control — Continue the current T2E chat on your phone",
      "browser: Browser — Open the browser panel",
      "usage: Usage — Check AI usage",
      "memory: Memory — View project memory",
      "changes: Changed files — View project changes",
      "workflow: Workflow — View saved workflows and their run status",
      "artifacts: Output — See the files you made in one place",
      "board: Collaboration board — Check project task claims, completions and handoff mentions. In a bot chat, the bot's work board",
      "review: Cross-review — Claude·Codex·Gemini review tools",
      "skills: Skills — Manage global and project skills",
      "insights: Insights — Analyze local sessions, tokens and cache hit rate",
      "polish: Polish — Polish your writing",
      "weather: Weather — Check the weather",
      "settings: Settings — Open app settings",
      "projects: Projects — Go to the project list",
      "todo: To-do — Record and manage to-dos",
      "journal: Journal — Record the project work journal",
      "create: Creation status — See work in progress and finished results",
      "connectors: Connectors — Connected services and tools",
      "routines: Routines — Manage scheduled and repeating tasks",
      "inbox: Inbox — Check all notifications",
      "storage: Storage — Check space in this chat and clean up only what you choose",
      "memory-reset: Memory cleanup — Preview bot memory, then smart-clean or reset it",
      "new: New chat — Open the new session panel",
      "model: Model — Open the model picker",
      "effort: Effort — Open the reasoning effort picker",
      "attach: Attach a file — Open the file picker",
      "help: Command guide — List of supported commands",
    ],
    [
      "simulator: 시뮬레이터 — iOS·Android 기기 조작과 에이전트 인계",
      "mcp: MCP 연결 — Claude Code 연결 확인·로그인",
      "deployments: 배포 대시보드 — GCP·Vercel·Oracle 배포와 서버 상태",
      "terminal: 터미널 — 프로젝트 터미널 열기",
      "chrome: 기존 Chrome 연결 — 프로젝트 태그의 기존 Chrome 프로필 설정",
      "gmail: Gmail 연결 — Google 로그인으로 메일 읽기 연결",
      "key: 키 등록 — 대화에 노출 없이 금고에 키 저장",
      "rename: 이름 변경 — 대화 이름 변경",
      "resume: 대화 이어하기 — 저장된 대화 선택",
      "status: 사용량 — 구독 사용 한도와 토큰 사용량 확인",
      "compact: 대화 압축 — 실행기의 원래 컨텍스트 압축 실행",
      "remote-control: 원격 제어 — 휴대폰에서 현재 티투이 대화 이어가기",
      "browser: 브라우저 — 브라우저 패널 열기",
      "usage: 사용량 — AI 사용량 확인",
      "memory: 메모리 — 프로젝트 메모리 보기",
      "changes: 변경 파일 — 프로젝트 변경 사항 보기",
      "workflow: 워크플로우 — 저장한 워크플로우와 실행 상태 보기",
      "artifacts: 결과물 — 생성한 파일 모아 보기",
      "board: 협업 보드 — 프로젝트 태스크 점유·완료와 인계 멘션 확인. 봇 대화에서는 봇의 작업 보드",
      "review: 상호 리뷰 — Claude·Codex·Gemini 리뷰 도구",
      "skills: 스킬 — 전역·프로젝트 스킬 관리",
      "insights: 인사이트 — 로컬 세션·토큰·캐시 히트율 분석",
      "polish: 윤문 — 글 다듬기",
      "weather: 날씨 — 날씨 확인",
      "settings: 설정 — 앱 설정 열기",
      "projects: 프로젝트 — 프로젝트 목록으로 이동",
      "todo: 할 일 — 할 일 기록·관리",
      "journal: 일지 — 프로젝트 작업 일지 기록",
      "create: 생성 현황 — 진행 중인 작업과 완성된 결과 보기",
      "connectors: 커넥터 — 연결한 서비스와 도구",
      "routines: 루틴 — 예약·반복 작업 관리",
      "inbox: 알림함 — 통합 알림 확인",
      "storage: 저장 공간 — 이 대화에서 용량을 확인하고 고른 것만 정리",
      "memory-reset: 기억 세척 — 봇 기억 미리보기와 스마트 세척·초기화",
      "new: 새 대화 — 새 세션 패널 열기",
      "model: 모델 — 모델 선택 창 열기",
      "effort: 에포트 — 추론 강도 선택 창 열기",
      "attach: 파일 첨부 — 파일 선택 창 열기",
      "help: 명령어 안내 — 지원하는 명령어 목록",
    ],
  ],
  [
    "storage groups",
    (t) =>
      ["cache/a", "temp/b", "media/c", "sessions/d", "attachments/e", "other/f"].map(
        (id) => storageItemLabel(t, id).group,
      ),
    ["Cache", "Temporary files", "Finished media", "Archived sessions", "Attachments", "other"],
    ["캐시", "임시 파일", "완성물", "보관 세션", "첨부", "other"],
  ],
  [
    "task states, day groups and what a task is doing",
    (t) => [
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
    ],
    [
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
    ],
    [
      ["확인 필요", "분석 중", "점검 중", "진행 중", "수정 중", "대기", "실패", "멈춤", "완료"],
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
    ],
  ],
  [
    "planned steps and a reviewed design in the task trail",
    (t) => {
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
    },
    [
      "Design review",
      "Starts after Draft",
      "Starts when the earlier task (Draft) ends.",
      "Design ✓ → Review ◐",
    ],
    ["설계 점검", "Draft 끝나면 시작", "앞 task(Draft)가 끝나면 시작해요.", "설계 ✓ → 점검 ◐"],
  ],
  [
    "a running task described in words",
    (t) => [
      activityText(t, "/bin/zsh -lc 'pnpm test'"),
      activityText(t, "/bin/zsh -lc 'echo hi'"),
      activityText(t, "Read", '{"file_path":"/w/PLAN.md"}'),
      activityText(t, "WebSearch"),
      activityText(t, "T2E · journal_save"),
      activityText(t, "call_mcp_tool", '{"action":"todo_update"}'),
      activityText(t, "Bash", '{"command":"git status"}'),
      progressLine(t, { text: "TodoWrite", steps: 1 }),
      failureReason(t, "empty reply"),
      failureReason(t, "database is locked"),
      failureReason(t, "Run was interrupted"),
      failureReason(t, ""),
    ],
    [
      "Run tests",
      "Run a command",
      "Read a file · PLAN.md",
      "Search the web",
      "T2E tool journal_save",
      "T2E tool · todo_update",
      "Review changes",
      "Update to-dos",
      "The reply was empty.",
      "Saving was briefly blocked, so it stopped.",
      "The run was cut off partway.",
      "It failed.",
    ],
    [
      "테스트 실행",
      "명령 실행",
      "파일 읽기 · PLAN.md",
      "웹 검색",
      "티투이 도구 journal_save",
      "티투이 도구 · todo_update",
      "변경 내용 확인",
      "할 일 정리",
      "답이 비어 있었어요.",
      "저장이 잠시 막혀 멈췄어요.",
      "실행이 중간에 끊겼어요.",
      "실패했어요.",
    ],
  ],
]);

const shownLanguage: [string, () => unknown, unknown, unknown][] = [
  [
    "an error made at the moment it happens",
    () => textError((t) => t("Check the date.", "날짜를 확인해 주세요.")).message,
    "Check the date.",
    "날짜를 확인해 주세요.",
  ],
  ["the title of a new pane", () => newPane().title, "New chat", "새 대화"],
  [
    "the name of an unnamed piece of media",
    () => mediaReference("https://example.com/x.png", "p", "")?.name,
    "Output",
    "결과물",
  ],
  [
    "the Git confirmation",
    () => gitConfirmText({ op: "push" }),
    'Run this Git action?\n{\n  "op": "push"\n}',
    '이 Git 작업을 실행할까요?\n{\n  "op": "push"\n}',
  ],
  [
    "the name a phone shows for a Mac-only panel",
    () => {
      const named: string[] = [];
      openPhonePanel("terminal", {} as never, (name) => named.push(name));
      openPhonePanel("addon:x", {} as never, (name) => named.push(name));
      return named;
    },
    ["Terminal", "Add-on"],
    ["터미널", "애드온"],
  ],
];

for (const [name, run, english, korean] of shownLanguage)
  test(`${name} follows the display language`, (t) => {
    t.after(() => setDisplayLanguage("ko"));
    setDisplayLanguage("ko");
    assert.deepEqual(run(), korean);
    setDisplayLanguage("en");
    assert.deepEqual(run(), english);
  });
