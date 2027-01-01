import assert from "node:assert/strict";
import { test } from "node:test";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import { asksForKey, asksForWeather } from "../src/lib/slash-commands.ts";
import {
  MEMORY_RESET_REQUEST,
  STORAGE_REQUEST,
  filterSlash,
  listedSlashCommands,
  matchSlash,
  slashCommands,
  slashRequest,
} from "../src/lib/slash-commands.ts";
import { type Text, textFor } from "../src/lib/translation.ts";
test("slash commands resolve exact names; ordinary prompts and unknown commands remain distinct", () => {
  assert.equal(matchSlash("일을 해줘"), null);
  assert.equal(matchSlash("/unknown"), undefined);
  assert.equal(
    matchSlash(" /USAGE "),
    slashCommands.find((c) => c.name === "usage"),
  );
  assert.equal(matchSlash("/browser https://example.com"), undefined);
});
test("launcher searches command names and Korean labels", () => {
  assert.equal(filterSlash("/", textFor("ko")).length, slashCommands.length);
  assert.ok(filterSlash("/mem", textFor("ko")).some((c) => c.name === "memory"));
  assert.ok(filterSlash("/날씨", textFor("ko")).some((c) => c.name === "weather"));
  assert.equal(new Set(slashCommands.map((c) => c.name)).size, slashCommands.length);
});
test("/storage and /memory-reset turn into requests while panel commands send nothing", () => {
  assert.equal(slashRequest(" /storage "), STORAGE_REQUEST(textFor("ko")));
  assert.equal(slashRequest(" /memory-reset "), MEMORY_RESET_REQUEST(textFor("ko")));
  assert.equal(slashRequest("/usage"), null);
  assert.equal(slashRequest("/storage now"), null);
  assert.ok(filterSlash("/저장", textFor("ko")).some((c) => c.name === "storage"));
  assert.ok(filterSlash("/세척", textFor("ko")).some((c) => c.name === "memory-reset"));
});

test("slash command labels and descriptions", () => {
  const run = (t: Text) =>
    listedSlashCommands(t).map((c) => `${c.name}: ${c.label} — ${c.description}`);
  assert.deepEqual(run(textFor("ko")), [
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
  ]);
  assert.deepEqual(run(textFor("en")), [
    "simulator: Simulator — Control iOS and Android devices and hand off to an agent",
    "mcp: MCP connections — Check and sign in to Claude Code connections",
    "deployments: Deployment dashboard — GCP, Vercel and Oracle deployments and server status",
    "terminal: Terminal — Open the project terminal",
    "chrome: Existing Chrome connection — Set up the existing Chrome profile for the project tag",
    "gmail: Connect Gmail — Connect Google sign-in to read mail",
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
  ]);
});

for (const lang of ["en", "ko"] as const) {
  test(`storage and memory reset requests use the display language in ${lang}`, (ctx) => {
    ctx.after(() => setDisplayLanguage("ko"));
    setDisplayLanguage(lang);
    const t = textFor(lang);
    assert.ok(String(slashRequest("/storage")).startsWith(t("Check storage", "저장 공간을")));
    assert.ok(String(slashRequest("/memory-reset")).includes("dryRun: true"));
  });
}

for (const lang of ["en", "ko"] as const) {
  test(`Keys and weather use the input language in ${lang}`, (ctx) => {
    ctx.after(() => setDisplayLanguage("ko"));
    setDisplayLanguage(lang);
    for (const input of [
      "새 API 키 등록",
      "키를 좀 추가",
      "add new API key",
      "save key",
      "enter Gemini key",
      "register MiniMax key",
    ])
      assert.ok(asksForKey(input));
    for (const input of ["키워드 추가", "api keys", "add keyboard", "register a user", "store key"])
      assert.ok(!asksForKey(input));
    for (const input of ["날씨", "서울 날씨 보여 줘", "weather", "show Seoul weather"])
      assert.ok(asksForWeather(input));
    for (const input of ["discuss weather", "weathering", "서울 날씨"])
      assert.ok(!asksForWeather(input));
  });
}

import { resolveEngineCommand } from "../src/lib/engine-commands.ts";

test("large catalogs index aliases once and preserve longest matches", () => {
  let reads = 0;
  const all = Array.from({ length: 160 }, (_, i) => {
    const name = i < 2 ? `team${i}:common` : `team:code-review-${i}`;
    return {
      get name() {
        reads++;
        return name;
      },
      insert: `/${name}`,
      enabled: true,
      description: "",
    };
  });
  assert.equal(resolveEngineCommand("/team0:common", all)?.command, all[0]);
  reads = 0;
  assert.equal(resolveEngineCommand("/common", all), null);
  assert.equal(resolveEngineCommand("$code-review-159", all)?.command, all[159]);
  assert.equal(
    resolveEngineCommand("/code review 159  run now", all)?.text,
    "/team:code-review-159 run now",
  );
  assert.equal(reads, 0);
});
