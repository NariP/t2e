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

const events = `window.__TAURI_INTERNALS__.transformCallback = () => 1;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };`;

const cases: Case[] = [
  {
    name: "browser page buttons",
    setup: 'import { BrowserPageButtons } from "./components/browser-page-buttons";',
    component: "<BrowserPageButtons disabled={false} sound act={() => {}} />",
    en: { text: [], labels: ["Back", "Forward", "Refresh", "Mute"] },
    ko: { text: [], labels: ["뒤로", "앞으로", "새로고침", "소리 끄기"] },
  },
  {
    name: "browser start page",
    setup: `import { BrowserWorkspace } from "./components/browser-workspace";
      ${events}`,
    component: '<BrowserWorkspace org="all" active suspended={false} seed={null} />',
    en: {
      text: [
        "Browser per space",
        "Choose an organization in the sidebar.",
        "Each space keeps its own tabs and sign-ins.",
      ],
    },
    ko: {
      text: [
        "공간별 브라우저",
        "사이드바에서 조직을 선택해 주세요.",
        "각 공간의 탭과 로그인 상태가 따로 유지돼요.",
      ],
    },
  },
  {
    name: "browser toolbar",
    setup: `import { BrowserWorkspace } from "./components/browser-workspace";
      ${events}`,
    component: '<BrowserWorkspace org="personal" active suspended={false} seed={null} />',
    en: {
      text: ["New tab", "Web tools in the same sign-in space share their sign-ins."],
      labels: [
        "Browser tabs",
        "Close New tab tab",
        "Web address",
        "Sign in from the vault",
        "Fill the form with my info",
        "Connect a Chrome profile",
        "Open in default browser",
      ],
    },
    ko: {
      text: ["새 탭", "같은 로그인 공간의 웹 도구는 로그인 상태를 함께 사용해요."],
      labels: [
        "브라우저 탭",
        "새 탭 탭 닫기",
        "웹 주소",
        "금고에서 로그인 입력",
        "내 정보로 폼 채우기",
        "Chrome 프로필 연결",
        "기본 브라우저에서 열기",
      ],
    },
  },
  {
    name: "autofill profile form",
    setup: 'import { BrowserAutofill } from "./components/browser-autofill";',
    component: '<BrowserAutofill org="personal" tab="t1" onClose={() => {}} />',
    invoke: (command) => (command === "browser_form_profile" ? {} : null),
    en: {
      text: [
        "My info",
        "Name",
        "Postal code",
        "Company or organization",
        "Only the info you enter is used. Don't save passwords or payment details here.",
        "Save and check fields",
      ],
      labels: ["Autofill Address"],
    },
    ko: {
      text: [
        "내 정보",
        "이름",
        "우편번호",
        "회사·소속",
        "입력한 정보만 사용해요. 비밀번호·결제 정보는 여기에 저장하지 마세요.",
        "저장하고 항목 확인",
      ],
      labels: ["자동 입력 주소"],
    },
  },
  {
    name: "saved sign-in dialog",
    setup: 'import { BrowserSavedLogin } from "./components/browser-saved-login";',
    component: '<BrowserSavedLogin org="personal" tab="t1" onClose={() => {}} />',
    invoke: (command) =>
      command === "browser_login"
        ? { origin: "https://example.com", ticket: "k", accounts: [] }
        : null,
    en: {
      text: [
        "Sign in from the vault",
        "Uses a saved account that matches the current site.",
        "Site to fill",
        "No saved password matches this site and account tag.",
        "Fill sign-in details",
      ],
    },
    ko: {
      text: [
        "금고에서 로그인 입력",
        "현재 사이트와 일치하는 저장된 계정을 사용해요.",
        "입력할 사이트",
        "이 사이트와 계정 태그에 맞는 저장된 비밀번호가 없어요.",
        "로그인 정보 입력",
      ],
    },
  },
  {
    name: "code view lists",
    setup: `import { ChangeList } from "./components/code-view/change-list";
      import { FileList } from "./components/code-view/file-list";
      import { PlainFolderNote, TruncatedList, TruncatedText } from "./components/code-view/file-notes";
      import { PageToggle } from "./components/code-view/page-toggle";
      const files = Array.from({ length: 401 }, (_, i) => "f" + i + ".ts");`,
    component: `<>
      <ChangeList changes={{ files: [] }} failed={false} path="" pick={() => {}} />
      <FileList listing={{ files, truncated: false }} failed={false} path="" query="" onQuery={() => {}} pick={() => {}} />
      <PlainFolderNote />
      <TruncatedList shown={5000} />
      <TruncatedText />
      <PageToggle kind="html" mode="code" onChange={() => {}} />
    </>`,
    en: {
      text: [
        "No changed files.",
        "400 of 401. Search by name.",
        "Not a Git repository, so changed files aren't shown.",
        "The file is large, so only the first 256KB is shown.",
        "Code",
        "Page",
      ],
      labels: ["Find files", "HTML view"],
    },
    ko: {
      text: [
        "바뀐 파일이 없어요.",
        "401개 중 400개. 이름으로 찾아 주세요.",
        "Git 저장소가 아니라 바뀐 파일은 보여 주지 않아요.",
        "파일이 커서 앞부분 256KB만 보여 줘요.",
        "코드",
        "화면",
      ],
      labels: ["파일 찾기", "HTML 보기"],
    },
  },
  {
    name: "html page view",
    setup: 'import { HtmlView } from "./components/code-view/html-view";',
    component: '<HtmlView projectId="p" path="index.html" />',
    invoke: () => new Promise(() => {}),
    en: {
      text: ["Wide", "Phone width", "Refresh", "Open in browser", "Opening the page…"],
      labels: ["Page width"],
    },
    ko: {
      text: ["넓게", "폰 폭", "새로고침", "브라우저에서 열기", "화면을 여는 중…"],
      labels: ["화면 폭"],
    },
  },
  {
    name: "terminal panel",
    setup: 'import { TerminalPanel } from "./components/terminal-panel";',
    component: '<TerminalPanel scope="personal" active={false} />',
    en: {
      text: ["Terminal", "Inject keys as environment variables"],
      labels: ["Refresh terminals", "New terminal"],
    },
    ko: {
      text: ["터미널", "환경 변수 키 주입"],
      labels: ["터미널 새로고침", "새 터미널"],
    },
  },
  {
    name: "MCP panel",
    setup: 'import { McpPanel } from "./components/mcp-panel";',
    component: '<McpPanel scope="personal" active={false} />',
    en: {
      text: ["MCP connections", "Check the connections you used in Claude Code and sign in."],
      labels: ["Refresh MCP connections"],
    },
    ko: {
      text: ["MCP 연결", "Claude Code에서 쓰던 연결을 확인하고 로그인해요."],
      labels: ["MCP 연결 새로고침"],
    },
  },
  {
    name: "simulator panel",
    setup: 'import { SimulatorPanel } from "./components/simulator-panel";',
    component: '<SimulatorPanel scope="s1" active={false} />',
    en: { text: ["Choose a device", "Connect"], labels: ["Simulator", "Refresh devices"] },
    ko: { text: ["기기를 선택하세요", "연결"], labels: ["시뮬레이터", "기기 새로고침"] },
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
