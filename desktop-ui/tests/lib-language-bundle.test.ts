import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import { validateDiagram } from "../src/lib/chat-blocks.ts";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import { mobileCommand } from "../src/lib/host-mobile.ts";
import { periodRange } from "../src/lib/journal-view.ts";
import { textFor } from "../src/lib/translation.ts";

const src = resolve(import.meta.dirname, "../src");
const bundle = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
      import { autonomyOptions, botAskOptions, botState, botStatusLabel, duration, relativeTime, taskStatusLabel } from "./lib/bots";
      import { displayProfileMeta } from "./lib/runner-profiles";
      import { applyPreferences, settingLabel } from "./lib/settings";
      import { estimateLabel } from "./lib/usage";
      import { parseAgentUi } from "./lib/agent-ui-catalog";
      import { speechFallback } from "./lib/speech-input";
      import { setDisplayLanguage } from "./lib/error-text";
      import { textFor } from "./lib/translation";
      import { panelTitle } from "./lib/panel-catalog";
      import { listedSlashCommands, slashRequest } from "./lib/slash-commands";
      import { noticeDisplay } from "./lib/notice-display";
      import { outcomeText } from "./lib/decision-timeline";
      import { withQuote } from "./lib/reply-quote";
      import { HAND_BACK_PROMPT } from "./lib/session-status";
      import { hostCommand } from "./lib/host-commands";

      window.lib = {
        resume: HAND_BACK_PROMPT,
        hostCommand,
        panelTitle, listedSlashCommands, slashRequest, noticeDisplay, outcomeText, withQuote,
        autonomyOptions, botAskOptions, botState, botStatusLabel, duration, relativeTime, taskStatusLabel,
        displayProfileMeta, applyPreferences, settingLabel, estimateLabel, parseAgentUi,
        speechFallback, setDisplayLanguage, textFor,
      };
    `,
  },
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"' },
});

type Lib = Record<string, (...args: unknown[]) => unknown>;
async function lib(t: TestContext) {
  const view = mountDesktop((await bundle).outputFiles[0].text, { invoke: async () => null });
  t.after(() => view.close());
  return (view.doc.defaultView as unknown as { lib: Lib }).lib;
}

const failed = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return (error as Error).message;
  }
  return "";
};

const at = "2026-03-01T10:00:00Z";
const now = Date.parse("2026-03-01T10:02:00Z");
const bot = (over: object = {}) => ({
  id: "b",
  name: "Moody",
  status: "active",
  responsibility: "Watch the build",
  sessionIds: [],
  flows: [],
  ...over,
});
const task = (over: object) => ({
  id: "t",
  projectId: "p",
  botId: "b",
  kind: "bot-task",
  title: "Deploy",
  status: "running",
  updatedAt: at,
  activities: [],
  ...over,
});

function botLines(l: Lib, language: "en" | "ko") {
  const t = l.textFor(language);
  const line = (b: object, sessions: object[]) =>
    (l.botState(bot(b), sessions, t, now) as { line: string; waiting?: string }).line;
  const waiting = (b: object, sessions: object[]) =>
    (l.botState(bot(b), sessions, t, now) as { waiting?: string }).waiting;
  const flow = (kind: string) => ({
    id: "f",
    title: "Weekly",
    status: "draft",
    updatedAt: at,
    waiting: { kind, text: "Pick one", blocking: true },
  });
  const ids = { sessionIds: ["t", "u"] };
  return [
    line({ flows: [flow("approve")] }, []),
    ["approve", "decide", "todo", "failed", "approval"].map((kind) =>
      waiting({ flows: [flow(kind)] }, []),
    ),
    line(ids, [task({ status: "waiting", approvals: [{ title: "Push" }] })]),
    line(ids, [
      task({ status: "waiting", approvals: [{ title: "Push" }] }),
      task({ id: "u", status: "waiting" }),
    ]),
    line(ids, [task({ status: "waiting" })]),
    line(ids, [task({ status: "waiting" }), task({ id: "u", status: "waiting" })]),
    waiting(ids, [task({ status: "waiting" })]),
    line(ids, [task({ status: "failed", error: "Disk full\nmore" })]),
    waiting(ids, [task({ status: "failed" })]),
    line(ids, [task({})]),
    line(ids, [task({ status: "completed" })]),
    line({ status: "paused" }, []),
  ];
}

test("a bot's state, permission and autonomy texts follow the display language", async (t) => {
  const l = await lib(t);
  const texts = (language: "en" | "ko") => {
    const tr = l.textFor(language);
    return [
      (l.botAskOptions(tr) as { label: string; hint: string }[]).map((o) => [o.label, o.hint]),
      (l.autonomyOptions(tr) as { label: string; hint: string }[]).map((o) => [o.label, o.hint]),
      ["completed", "running", "waiting", "queued", "sleeping", "failed", "stopped", "odd"].map(
        (s) => l.taskStatusLabel(tr, s),
      ),
      ["proposed", "active", "paused", "dismissed"].map((s) => l.botStatusLabel(tr, s)),
      botLines(l, language),
    ];
  };
  assert.deepEqual(structuredClone(texts("ko")), [
    [
      ["배포·게시", "문서·패키지·설정 등을 외부에 올릴 때 다시 묻지 않아요."],
      ["브랜치 병합", "작업을 마친 코드를 기본 브랜치에 합칠 때 다시 묻지 않아요."],
      [
        "외부 전송·답장",
        "정해진 봇 흐름 안의 외부 전송·답장을 다시 묻지 않아요. (커넥터 쓰기는 별도 확인)",
      ],
      ["작업 폴더 밖 삭제", "프로젝트 폴더 바깥 파일을 지울 때 다시 묻지 않아요."],
    ],
    [
      ["조용히", "결과를 기록만 하고 먼저 말 걸지 않아요."],
      ["제안", "다음 할 일을 버튼으로 제안하고, 고르면 진행해요."],
      ["알아서", "범위 안에서 다음 일을 직접 맡겨요. 세 번 이어지면 멈추고 물어봐요."],
    ],
    ["완료", "진행 중", "확인 대기", "대기 중", "기다리는 중", "실패", "중단", undefined],
    ["만들기 확인 전", "사용 중", "일시정지", "숨김"],
    [
      "Weekly — 승인해 주세요",
      ["승인 대기", "결정 대기", "내가 할 일", "실패", "결정 대기"],
      "Push — 확인해 주세요",
      "Push — 확인해 주세요 외 1건",
      "Deploy 확인이 필요해요",
      "Deploy 확인이 필요해요 외 1건",
      "결정 대기",
      "실패: Disk full",
      "실패",
      "Deploy 진행 중",
      "Deploy 끝났어요",
      "일시정지됨",
    ],
  ]);
  assert.deepEqual(structuredClone(texts("en")), [
    [
      [
        "Publish and release",
        "Doesn't ask again before putting documents, packages or settings online.",
      ],
      ["Merge branches", "Doesn't ask again before merging finished code into the default branch."],
      [
        "Send and reply outside",
        "Doesn't ask again before sending or replying outside within a set bot flow. (Connector writes are confirmed separately.)",
      ],
      [
        "Delete outside the work folder",
        "Doesn't ask again before deleting files outside the project folder.",
      ],
    ],
    [
      ["Quiet", "Only records results and doesn't speak first."],
      ["Suggest", "Suggests the next task as buttons and goes ahead when you choose one."],
      [
        "On its own",
        "Assigns the next task itself within its scope. Stops and asks after three in a row.",
      ],
    ],
    [
      "Done",
      "In progress",
      "Waiting for review",
      "Waiting",
      "Waiting to continue",
      "Failed",
      "Stopped",
      undefined,
    ],
    ["Not yet confirmed", "In use", "Paused", "Hidden"],
    [
      "Weekly — please approve",
      [
        "Waiting for approval",
        "Waiting for a decision",
        "Your to-do",
        "Failed",
        "Waiting for a decision",
      ],
      "Push — please review",
      "Push — please review, and 1 more",
      "Deploy needs review",
      "Deploy needs review, and 1 more",
      "Waiting for a decision",
      "Failed: Disk full",
      "Failed",
      "Deploy in progress",
      "Deploy is done",
      "Paused",
    ],
  ]);
});

test("how long ago and how long it took read in both languages", async (t) => {
  const l = await lib(t);
  const noon = Date.UTC(2026, 0, 1, 12, 0, 0);
  const ago = (minutes: number) => new Date(noon - minutes * 60000).toISOString();
  const times = (language: "en" | "ko") => {
    const tr = l.textFor(language);
    return [
      l.relativeTime(tr, ago(0), noon),
      l.relativeTime(tr, ago(5), noon),
      l.relativeTime(tr, "not a time", noon),
      l.duration(tr, 20000),
      l.duration(tr, 5 * 60000),
      l.duration(tr, 125 * 60000),
    ];
  };
  assert.deepEqual(times("ko"), ["방금", "5분", "", "1분 미만", "5분", "2시간 5분"]);
  assert.deepEqual(times("en"), ["Just now", "5 min", "", "Under 1 min", "5 min", "2 hr 5 min"]);
});

test("a bot that thinks shows it in both languages", async (t) => {
  const l = await lib(t);
  const think = (language: "en" | "ko", status: string) =>
    (
      l.botState(
        bot({ projectId: "b", chatSessionId: "c" }),
        [{ id: "c", projectId: "b", kind: "bot-chat", status, updatedAt: at, activities: [] }],
        l.textFor(language),
        now,
      ) as { line: string }
    ).line;
  assert.deepEqual(
    [think("ko", "running"), think("ko", "queued")],
    ["생각 중…", "순서를 기다리는 중…"],
  );
  assert.deepEqual(
    [think("en", "running"), think("en", "queued")],
    ["Thinking…", "Waiting for its turn…"],
  );
});

test("settings, profiles and usage labels follow the display language", async (t) => {
  const l = await lib(t);
  const keys = [
    "my-agent.theme",
    "my-agent.sidebar-collapsed",
    "my-agent.model.claude",
    "my-agent.effort.claude",
    "my-agent.model.codex",
    "my-agent.effort.codex",
    "my-agent.model.gemini",
    "my-agent.effort.gemini",
    "t2e.review.first",
    "t2e.review.second",
    "t2e.run-records.days",
    "t2e.bot-motion",
    "t2e.debug",
    "t2e.hide",
    "toString",
  ];
  const hidden = { on: true, orgs: ["work"], words: [] };
  const profile = { label: "Work", accountHint: "me", orgId: "work" };
  const texts = (language: "en" | "ko") => {
    const tr = l.textFor(language);
    return [
      keys.map((key) => l.settingLabel(tr, key)),
      (l.displayProfileMeta(profile, hidden, tr) as { label: string }).label,
      l.estimateLabel(tr, null),
      l.estimateLabel(tr, 1.5, true),
      l.speechFallback(tr),
    ];
  };
  assert.deepEqual(structuredClone(texts("ko")), [
    [
      "테마",
      "사이드바 접기",
      "Claude 기본 모델",
      "Claude 기본 에포트",
      "Codex 기본 모델",
      "Codex 기본 에포트",
      "Gemini 기본 모델",
      "Gemini 기본 에포트",
      "첫 리뷰 실행기",
      "교차 검증 실행기",
      "실행 기록 보관 일수",
      "봇 움직임",
      "디버그",
      "가리기",
      "toString",
    ],
    "프로필",
    "단가 미등록",
    "$1.50 · 가격 확인 모델만",
    "휴대폰 키보드의 마이크로도 입력할 수 있어요. iPhone에서는 Safari로 열고 Siri 또는 받아쓰기 설정을 확인해 주세요.",
  ]);
  assert.deepEqual(structuredClone(texts("en")), [
    [
      "Theme",
      "Collapse sidebar",
      "Claude default model",
      "Claude default effort",
      "Codex default model",
      "Codex default effort",
      "Gemini default model",
      "Gemini default effort",
      "First review runner",
      "Cross-check runner",
      "Days to keep run records",
      "Bot motion",
      "Debug",
      "Privacy mode",
      "toString",
    ],
    "Profile",
    "No price set",
    "$1.50 · priced models only",
    "You can also type with the microphone on your phone's keyboard. On iPhone, open this in Safari and check the Siri or Dictation settings.",
  ]);
});

test("errors from settings, screens and checks are written in the display language", async (t) => {
  const l = await lib(t);
  const shown = async (language: "en" | "ko") => {
    l.setDisplayLanguage(language);
    setDisplayLanguage(language);
    const apply = (key: string, value: string) =>
      failed(() => l.applyPreferences([{ key, value }]));
    return [
      apply("unknown", "x"),
      apply("my-agent.theme", "blue"),
      apply("my-agent.sidebar-collapsed", "x"),
      apply("t2e.review.first", "x"),
      apply("my-agent.effort.claude", "x"),
      apply("t2e.run-records.days", "x"),
      apply("t2e.bot-motion", "x"),
      apply("t2e.debug", "x"),
      apply("t2e.hide", "x"),
      apply("my-agent.model.claude", "a\nb"),
      failed(() => l.parseAgentUi("{}")),
      failed(() => validateDiagram("hello")),
      failed(() => periodRange("2026-13-40", "day")),
      await mobileCommand("mobile_frame", {}).catch((error: Error) => error.message),
    ];
  };
  t.after(() => setDisplayLanguage("ko"));
  assert.deepEqual(await shown("ko"), [
    "지원하지 않는 설정입니다.",
    "테마를 확인하세요.",
    "사이드바 값을 확인하세요.",
    "리뷰 실행기를 확인하세요.",
    "에포트 값을 확인하세요.",
    "보관 일수를 확인하세요.",
    "봇 움직임 값을 확인하세요.",
    "디버그 값을 확인하세요.",
    "가리기 값을 확인하세요.",
    "설정값을 확인하세요.",
    "화면 구성 요소를 확인하세요.",
    "도식 종류를 확인해 주세요. flowchart, sequenceDiagram 등으로 시작해야 해요.",
    "날짜를 확인해 주세요.",
    "기기를 연결할 대화를 선택해 주세요.",
  ]);
  assert.deepEqual(await shown("en"), [
    "This setting isn't supported.",
    "Check the theme.",
    "Check the sidebar value.",
    "Check the review runner.",
    "Check the effort value.",
    "Check the number of days to keep.",
    "Check the bot motion value.",
    "Check the debug value.",
    "Check the privacy mode value.",
    "Check the setting value.",
    "Check the screen's elements.",
    "Check the diagram type. It must start with flowchart, sequenceDiagram or similar.",
    "Check the date.",
    "Choose the chat to connect the device to.",
  ]);
  assert.equal(textFor("en")("x", "y"), "x");
});

for (const lang of ["en", "ko"]) {
  for (const area of ["resume", "figma", "panels", "notices", "decisions", "quotes", "slash"]) {
    test(`remaining copy in ${area} follows ${lang}`, async (ctx) => {
      const api = await lib(ctx);
      api.setDisplayLanguage(lang);
      const t = textFor(lang);
      switch (area) {
        case "resume":
          assert.equal(
            api.resume(t),
            t(
              "This task was interrupted. Check the chat history and files and resume only the unfinished steps. Verify uncertain actions such as external sends before trying them again.",
              "중단된 작업이에요. 대화 기록과 파일 상태를 확인해서 끝난 부분은 반복하지 말고 남은 일만 이어서 해 주세요. 외부 전송처럼 결과가 불분명한 동작은 다시 실행하지 말고 먼저 확인해 주세요.",
            ),
          );
          break;
        case "figma":
          await assert.rejects(
            Promise.resolve(
              api.hostCommand("login_mcp_preset", { id: "figma", provider: "unknown" }),
            ),
            {
              message: t(
                "Use Claude Code or Codex to sign in.",
                "Figma MCP 로그인은 Claude Code와 Codex에서 지원합니다.",
              ),
            },
          );
          break;
        case "panels":
          assert.equal(api.panelTitle(t, "gmail"), t("Connect Gmail", "Gmail 연결"));
          assert.equal(
            api.panelTitle(t, "google-calendar"),
            t("Connect Google Calendar", "Google 캘린더 연결"),
          );
          assert.equal(api.panelTitle(t, "figma-login"), t("Sign in to Figma", "Figma 로그인"));
          break;
        case "notices": {
          const notice = api.noticeDisplay({
            service: "slack",
            title: "U123456789",
            body: "<#C123456789>",
          }) as { title: string; body: string };
          assert.equal(notice.title, t("New Slack message", "Slack 새 메시지"));
          assert.equal(notice.body, t("Channel", "대화방"));
          break;
        }
        case "decisions":
          assert.equal(
            api.outcomeText({ kind: "gitConnection", state: "accepted" }, t),
            t("✓ GitHub connected", "✓ GitHub 연결됨"),
          );
          break;
        case "quotes":
          assert.equal(
            api.withQuote("OK", { author: "A", text: "Hi" }),
            t("> Reply to A’s message:\n> Hi\n\nOK", "> A의 메시지에 답글:\n> Hi\n\nOK"),
          );
          break;
        case "slash": {
          const rows = api.listedSlashCommands(t) as { name: string; label: string }[];
          assert.equal(
            rows.find((row) => row.name === "gmail")?.label,
            t("Connect Gmail", "Gmail 연결"),
          );
          assert.ok(
            String(api.slashRequest("/storage")).startsWith(t("Check storage", "저장 공간을")),
          );
          assert.ok(String(api.slashRequest("/memory-reset")).includes("dryRun: true"));
          break;
        }
      }
    });
  }
}
