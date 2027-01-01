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

const usage = {
  context: { usedTokens: 117000, windowTokens: 234000 },
  cache_read_input_tokens: 90000,
  input_tokens: 10000,
};

const failedRow = {
  id: "t1",
  title: "Ship it",
  stage: "",
  state: "fail",
  sessionId: "s1",
  projectId: "p1",
  depth: 0,
  now: "",
  endedAt: "1",
  canHandBack: true,
};

const media = [
  { id: "m1", name: "a.png", kind: "image", url: "data:image/png;base64,AA==" },
  { id: "m2", name: "b.png", kind: "image", url: "data:image/png;base64,AA==" },
];

const cases: Case[] = [
  {
    name: "copy ID button",
    setup: 'import { CopyIdButton } from "./components/copy-id-button";',
    component: '<CopyIdButton id="abc" label="Chat ID" />',
    en: { text: [], labels: ["Copy Chat ID"] },
    ko: { text: [], labels: ["Chat ID 복사"] },
  },
  {
    name: "run permission control",
    setup: 'import { PermissionControl } from "./components/permission-control";',
    component: '<PermissionControl value="guarded" onChange={() => {}} />',
    en: { text: [], labels: ["Run permissions: Risky only"] },
    ko: { text: [], labels: ["실행 권한: 위험한 것만"] },
  },
  {
    name: "context usage panel",
    setup: `import { ContextUsagePanel } from "./components/context-indicator";
      const usage = ${JSON.stringify(usage)};`,
    component: "<ContextUsagePanel session={{ usage }} />",
    en: {
      text: [
        "Context usage",
        "117,000 / 234,000 tokens",
        "50% left",
        "Cache 90%",
        "Auto-compaction threshold · 130,000 tokens",
        "90% · Compaction soon",
        "Cache reuse",
        "Reused earlier context",
        "New input",
        "Read fresh this turn",
        "Based on this turn's input tokens as reported by the runner.",
      ],
      labels: ["Context usage"],
    },
    ko: {
      text: [
        "컨텍스트 사용량",
        "117,000 / 234,000 토큰",
        "50% 남음",
        "캐시 90%",
        "자동 압축 기준 · 130,000 토큰",
        "90% · 압축 임박",
        "캐시 재사용",
        "이전 맥락 재사용",
        "신규 입력",
        "이번 턴 새로 읽음",
        "실행기가 보고한 이번 턴 입력 토큰 기준이에요.",
      ],
      labels: ["컨텍스트 사용량"],
    },
  },
  {
    name: "context indicator",
    setup: `import { ContextIndicator } from "./components/context-indicator";
      const usage = ${JSON.stringify(usage)};`,
    component: "<ContextIndicator session={{ usage }} />",
    en: { text: [], labels: ["Context 50% left · Cache hits 90% · View details"] },
    ko: { text: [], labels: ["컨텍스트 50% 남음 · 캐시 적중 90% · 자세히 보기"] },
  },
  {
    name: "failed message",
    setup: 'import { SubmittedMessage } from "./components/submitted-draft";',
    component:
      '<SubmittedMessage drafts={[]} projectId="p" failed={[{ id: "f1", text: "", files: [] }]} />',
    en: {
      text: ["Couldn't send", "Check the attached files."],
      labels: ["My message", "Send again", "Cancel sending"],
    },
    ko: {
      text: ["전송하지 못했어요", "첨부 파일을 확인해 주세요."],
      labels: ["내 메시지", "다시 보내기", "전송 취소"],
    },
  },
  {
    name: "media lightbox",
    setup: `import { MediaLightbox } from "./components/media-lightbox";
      const media = ${JSON.stringify(media)};`,
    component: '<MediaLightbox items={media} start="m1" onClose={() => {}} />',
    en: { text: ["View image larger"], labels: ["Close", "Previous item", "Next item"] },
    ko: { text: ["그림 크게 보기"], labels: ["닫기", "이전 소재", "다음 소재"] },
  },
  {
    name: "media preview button",
    setup: `import { MediaPreviewButton } from "./components/media-preview";
      const media = ${JSON.stringify(media)};`,
    component: "<MediaPreviewButton item={media[0]} />",
    en: { text: ["Preview"], labels: ["View a.png larger"] },
    ko: { text: ["미리보기"], labels: ["a.png 크게 보기"] },
  },
  {
    name: "media load error",
    setup: `import { MediaContent } from "./components/media-content";
      const media = ${JSON.stringify(media)};`,
    component:
      '<MediaContent item={{ ...media[0], kind: "video" }} error="x" setError={() => {}} zoom={1} zoomer={null} setZoom={() => {}} />',
    en: { text: ["Could not load the video"] },
    ko: { text: ["영상을 불러오지 못했어요"] },
  },
  {
    name: "zoomable image",
    setup: 'import { ZoomableImage } from "./components/zoomable-image";',
    component:
      '<ZoomableImage src="data:image/png;base64,AA==" alt="a" zoom={1} onZoom={() => {}} />',
    en: { text: [], labels: ["Zoom and move the image"] },
    ko: { text: [], labels: ["이미지 확대 및 이동"] },
  },
  {
    name: "work steps",
    setup: 'import { WorkActivities } from "./components/work-activities";',
    component:
      '<WorkActivities activities={[{ text: "a", detail: "1" }, { text: "b", detail: "2" }]} />',
    en: { text: ["2 task records"] },
    ko: { text: ["작업 기록 2개"] },
  },
  {
    name: "side navigator",
    setup: 'import { SideNavigator } from "./components/side-navigator";',
    component:
      '<SideNavigator title="Docs" label="Docs list" storageKey="t2e.test.nav">x</SideNavigator>',
    en: { text: [], labels: ["Collapse Docs list"] },
    ko: { text: [], labels: ["Docs 목록 접기"] },
  },
  {
    name: "inline menu",
    setup: 'import { InlineMenu } from "./components/inline-menu";',
    component:
      '<InlineMenu label="Menu" selected={0} onPick={() => {}} items={[{ name: "/a", kind: "x", description: "Do a" }]} />',
    en: { text: ["↑↓ Move · Enter Choose · Esc Close"] },
    ko: { text: ["↑↓ 이동 · Enter 선택 · Esc 닫기"] },
  },
  {
    name: "profile switcher",
    setup: 'import { MultiProfileSwitcher } from "./components/multi-profile-switcher";',
    component: '<MultiProfileSwitcher runner="Claude" providerId="claude" />',
    invoke: (command) =>
      command === "custom_provider_profiles_list"
        ? [{ id: "a", providerId: "claude", label: "Work", vaultKeyAlias: "", isActive: true }]
        : null,
    en: {
      text: [
        "Global default profile",
        "Global default: Work",
        "running sessions (0) aren't interrupted.",
        "Manage profiles",
        "Profile name",
        "Profile Vault alias",
        "Add profile",
      ],
      labels: ["Claude profile switcher", "Claude global default profile", "Delete Work profile"],
    },
    ko: {
      text: [
        "전역 기본 프로필",
        "전역 기본: Work",
        "실행 중인 세션(0개)은 중단되지 않아요.",
        "프로필 관리",
        "프로필 이름",
        "프로필 Vault 별칭",
        "프로필 추가",
      ],
      labels: ["Claude 멀티 프로필 전환", "Claude 전역 기본 프로필", "Work 프로필 삭제"],
    },
  },
  {
    name: "failed tasks",
    setup: `import { FailedTasks } from "./components/failed-tasks";
      const row = ${JSON.stringify(failedRow)};`,
    component:
      '<FailedTasks rows={[row, { ...row, id: "t2" }]} bot={{ id: "b", chatSessionId: "c" }} />',
    en: {
      text: ["Failed", "Hand back", "Clear all failed"],
      labels: ["Failed tasks", "Open Ship it chat", "Say what to do with Ship it"],
    },
    ko: {
      text: ["실패", "다시 맡기기", "실패 모두 치우기"],
      labels: ["실패한 task", "Ship it 대화 열기", "Ship it 어떻게 할지 말하기"],
    },
  },
  {
    name: "lazy panel fallback",
    setup: `import { deferred } from "./components/deferred";
      const Lazy = deferred(() => new Promise(() => {}));`,
    component: "<Lazy />",
    en: { text: ["Loading…"] },
    ko: { text: ["불러오는 중…"] },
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
