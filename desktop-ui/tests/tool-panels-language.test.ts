import assert from "node:assert/strict";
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

const report = {
  collectedAt: "2026-12-12T12:00:00Z",
  startDate: "2026-12-06",
  today: "2026-12-12",
  rows: [
    {
      date: "2026-12-12",
      provider: "claude",
      model: "claude-sonnet",
      tokens: { input: 1000, cacheRead: 3000, cacheWrite: 0, cacheWriteHour: 0, output: 0 },
      requests: 1,
      sessions: 1,
      estimatedUsd: 0.5,
    },
  ],
  profiles: [
    {
      key: "term",
      kind: "terminal",
      provider: "claude",
      profileId: null,
      label: "Shell",
      orgId: null,
      tokens: { input: 1000, cacheRead: 0, cacheWrite: 0, cacheWriteHour: 0, output: 0 },
      requests: 2,
      estimatedUsd: 0.1,
      hasUnpriced: false,
    },
  ],
  filesScanned: 3,
  warnings: [],
  claudeFound: true,
  codexFound: false,
  pricingDate: "2026-12-01",
};

const insights = {
  totalSessions: 1,
  totalTokens: 82000,
  avgCacheHitRate: 90,
  totalPendingFollowUps: 1,
  hotspots: [
    {
      sessionId: "s-1",
      projectId: "p-1",
      projectName: "CoreApp",
      title: "Fix flaky test",
      provider: "claude",
      tokens: 82000,
      cacheHitRate: 90,
      pendingFollowUps: 1,
      status: "completed",
    },
  ],
  byProject: [{ projectId: "p-1", name: "CoreApp", tokens: 82000, sessions: 1 }],
  byBot: [],
};

const cases: Case[] = [
  {
    name: "weather panel",
    setup: 'import { WeatherPanel } from "./components/weather-panel";',
    component: "<WeatherPanel />",
    en: {
      text: ["Weather", "Use current Mac location", "Find place", "Could not load the weather."],
      labels: ["Weather place"],
    },
    ko: {
      text: ["날씨", "현재 Mac 위치 사용", "지역 찾기", "날씨를 불러오지 못했어요."],
      labels: ["날씨 지역"],
    },
  },
  {
    name: "polish panel",
    setup: 'import { PolishPanel } from "./components/polish-panel";',
    component: '<PolishPanel org="all" onVault={() => {}} />',
    invoke: (command) => (command === "vault_accounts" ? [] : null),
    en: {
      text: [
        "Polish",
        "Gemini Flash · Polishes sentences while keeping the facts and tone.",
        "Connect a Gemini key from the Vault",
        "Original",
        "Apply AI humanizer",
        "Polish with Flash",
        "Choose an organization or Shared in the sidebar.",
      ],
      labels: ["Text to polish"],
    },
    ko: {
      text: [
        "윤문",
        "Gemini Flash · 사실과 말투를 유지하면서 문장을 다듬어요.",
        "Vault에서 Gemini 키 연결",
        "원문",
        "AI 휴머니저 적용",
        "Flash로 윤문",
        "사이드바에서 조직 또는 공용을 선택하세요.",
      ],
      labels: ["윤문 원문"],
    },
  },
  {
    name: "cross-review panel",
    setup: 'import { ReviewPanel } from "./components/review-panel";',
    component: '<ReviewPanel org="personal" onProject={() => {}} />',
    en: {
      text: [
        "Cross-review",
        "A first review cross-checked by a different runner.",
        "Start cross-review",
        "Runs up to twice and uses your subscription.",
      ],
      labels: ["Review request"],
    },
    ko: {
      text: [
        "상호 리뷰",
        "첫 리뷰와 다른 실행기의 교차 검증.",
        "상호 리뷰 시작",
        "최대 2회 실행하며 구독 사용량을 사용합니다.",
      ],
      labels: ["리뷰 요청"],
    },
  },
  {
    name: "subscription limits",
    setup: 'import { SubscriptionLimits } from "./components/subscription-limits";',
    component: "<SubscriptionLimits />",
    en: {
      text: ["Subscription usage", "T2E subscription profile", "No subscription limits found."],
      labels: ["Claude Code subscription usage", "Refresh Claude Code usage"],
    },
    ko: {
      text: ["구독 사용량", "티투이 전용 구독 프로필", "조회된 구독 한도가 없어요."],
      labels: ["Claude Code 구독 사용량", "Claude Code 사용량 새로고침"],
    },
  },
  {
    name: "usage overview",
    setup: `import { UsageOverview } from "./components/usage-panel";
      const report = ${JSON.stringify(report)};`,
    component:
      '<UsageOverview report={report} loading={false} error="" refresh={() => {}} expanded />',
    en: {
      text: [
        "Usage trend",
        "Last 7 days",
        "All accounts · Based on locally recorded tokens",
        "API-price equivalent",
        "Used through T2E",
        "Directly in a terminal or elsewhere",
        "4K tokens · 1 request",
        "This converts your subscription usage; it isn't an extra charge.",
        "Regular input",
        "Cache writes",
        "Usage by model",
        "Actual local records",
        "Equivalent cost",
        "How it's counted",
        "Usage by profile",
        "External terminal",
        "1K tokens · 2 requests",
        "Prices checked: 2026-12-01",
        "Logs checked: 3",
      ],
      labels: ["Refresh usage", "Where it was used"],
    },
    ko: {
      text: [
        "사용량 추이",
        "최근 7일",
        "전체 계정 · 로컬에 기록된 토큰 기준",
        "API 단가 환산액",
        "티투이로 쓴 양",
        "터미널 등에서 직접",
        "4K 토큰 · 요청 1회",
        "구독 사용량의 환산값이며, 추가 청구 금액이 아니에요.",
        "일반 입력",
        "캐시 쓰기",
        "모델별 사용 내역",
        "실제 로컬 기록",
        "환산액",
        "집계 기준",
        "프로필별 사용량",
        "외부 터미널",
        "1K 토큰 · 요청 2회",
        "단가 확인: 2026-12-01",
        "확인한 로그 3개",
      ],
      labels: ["사용량 새로고침", "어디서 썼는지"],
    },
  },
  {
    name: "usage card",
    setup: `import { UsageCard } from "./components/usage-panel";
      const rows = ${JSON.stringify(report.rows)};`,
    component:
      '<UsageCard provider="claude" rows={rows} loading={false} available onDetails={() => {}} />',
    en: { text: ["API equivalent", "Cache 75%"], labels: ["View Claude Code usage details"] },
    ko: { text: ["API 환산액", "캐시 75%"], labels: ["Claude Code 사용량 상세 보기"] },
  },
  {
    name: "insights panel",
    setup: `import { InsightsPanel } from "./components/insights-panel";
      const data = ${JSON.stringify(insights)};`,
    component: '<InsightsPanel org="all" overrideData={data} onOpenSession={() => {}} />',
    en: {
      text: [
        "Local insights",
        "Local-only totals",
        "Sessions analyzed",
        "1 session",
        "Current context total",
        "Average cache hit rate",
        "Pending follow-ups",
        "1 request",
        "Token hotspots",
        "Cache 90%",
        "1 waiting",
        "Open",
        "Share by project",
      ],
      labels: ["Token hotspot sessions"],
    },
    ko: {
      text: [
        "로컬 인사이트",
        "로컬 전용 집계",
        "분석 세션",
        "1개",
        "현재 컨텍스트 합계",
        "평균 캐시 히트율",
        "대기 중인 후속 요청",
        "1건",
        "토큰 핫스팟",
        "캐시 90%",
        "대기 1건",
        "열기",
        "프로젝트별 비중",
      ],
      labels: ["토큰 핫스팟 세션"],
    },
  },
  {
    name: "resume chat picker",
    setup: 'import { ResumeSessionPicker } from "./components/resume-session-picker";',
    component: "<ResumeSessionPicker sessions={[]} projects={[]} onOpen={() => {}} />",
    en: {
      text: ["T2E", "No matching chats."],
      labels: ["Search chats", "Chat source", "Search session names"],
    },
    ko: {
      text: ["티투이", "일치하는 대화가 없어요."],
      labels: ["대화 검색", "대화 출처", "세션 이름 검색"],
    },
  },
  {
    name: "connect project dialog",
    setup: 'import { ConnectProjectDialog } from "./components/connect-project-dialog";',
    component:
      '<ConnectProjectDialog open org="personal" busy={false} error="" onOpenChange={() => {}} attempt={async () => {}} onConnected={() => {}} />',
    en: {
      text: [
        "Connect project",
        "The agent can read and edit files in the folder you choose.",
        "Project folder",
        "Choose folder",
        "Connect",
      ],
    },
    ko: {
      text: [
        "프로젝트 연결",
        "선택한 폴더에서 에이전트가 파일을 읽고 수정할 수 있습니다.",
        "프로젝트 폴더",
        "폴더 선택",
        "연결",
      ],
    },
  },
  {
    name: "Chrome panel",
    setup: 'import { ChromePanel } from "./components/chrome-panel";',
    component: '<ChromePanel scope="all" active />',
    en: { text: ["Connect Chrome"], labels: ["Chrome account tag"] },
    ko: { text: ["Chrome 연결"], labels: ["Chrome 계정 태그"] },
  },
  {
    name: "credential import notes",
    setup: `import { EnvImport } from "./components/env-import";
      import { PasswordImport } from "./components/password-import";`,
    component: '<><EnvImport org="all" /><PasswordImport org="all" /></>',
    en: { text: ["Choose the organization to import into in the Mac app."] },
    ko: { text: ["Mac 앱에서 가져올 조직을 선택해 주세요."] },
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
  const labels = () =>
    [...view.doc.querySelectorAll("[aria-label]")].map((node) => node.getAttribute("aria-label"));
  await view.find(
    () =>
      words.text.every((word) => body().includes(word)) &&
      (words.labels ?? []).every((label) => labels().includes(label)),
    item.name,
  );
  return { body: body(), labels: labels(), words };
}

for (const item of cases)
  for (const language of ["en", "ko"] as const)
    test(`the ${item.name} speaks the display language (${language})`, async (t) => {
      const { body, labels, words } = await render(t, item, language);
      for (const word of words.text) assert.ok(body.includes(word), word);
      for (const label of words.labels ?? []) assert.ok(labels.includes(label), label);
    });
