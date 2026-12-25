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

const outgoing = JSON.stringify({
  clientMessageId: "c1",
  projectId: "p",
  sessionId: "",
  provider: "claude",
  permissionMode: "guarded",
  prompt: "",
  files: [],
  phase: "failed",
  error: "x",
});

const navigation = `import { RemoteNavigation } from "./components/remote-navigation";
  const data = { projects: [], sessions: [] };
  const theme = { preference: "system", select: () => {} };
  const home = { available: false, install: async () => {} };`;

const cases: Case[] = [
  {
    name: "pairing screen",
    setup: 'import { RemotePairing } from "./components/remote-login";',
    component:
      '<RemotePairing name="Phone" onName={() => {}} code="" onCode={() => {}} busy={false} notice="" error="" onPair={() => {}} />',
    en: {
      text: [
        "Enter the pairing code made on your Mac.",
        "Device name",
        "8-digit pairing code",
        "Connect",
        "Both the Mac and the phone must be on Tailscale.",
      ],
    },
    ko: {
      text: [
        "Mac에서 만든 연결 코드를 입력해 주세요.",
        "기기 이름",
        "8자리 연결 코드",
        "연결",
        "Mac과 휴대폰 모두 Tailscale에 연결되어 있어야 해요.",
      ],
    },
  },
  {
    name: "connecting screen",
    setup: 'import { RemoteConnecting } from "./components/remote-login";',
    component: '<RemoteConnecting notice="" />',
    en: { text: ["Connecting to the Mac…"] },
    ko: { text: ["Mac에 연결하고 있어요…"] },
  },
  {
    name: "missing chat screen",
    setup: 'import { RemoteMissingChat } from "./components/remote-login";',
    component: "<RemoteMissingChat onBack={() => {}} />",
    en: {
      text: [
        "Can't open this chat",
        "The chat was deleted or this device can't access its project.",
        "My chats",
      ],
    },
    ko: {
      text: [
        "이 대화를 열 수 없어요",
        "대화가 삭제됐거나 이 기기에 해당 프로젝트 접근 권한이 없어요.",
        "내 대화 목록",
      ],
    },
  },
  {
    name: "empty phone chat",
    setup: 'import { RemoteEmptyChat } from "./components/remote-transcript";',
    component: "<><RemoteEmptyChat connected /><RemoteEmptyChat connected={false} /></>",
    en: {
      text: [
        "Start a new chat",
        "Open chats from your Mac in the menu at the top right.",
        "No shared projects",
        "Check the organizations shared with this device in the Mac's remote access settings.",
      ],
    },
    ko: {
      text: [
        "새 대화를 시작해요",
        "오른쪽 위 메뉴에서 Mac에서 쓰던 대화를 열 수 있어요.",
        "공유된 프로젝트가 없어요",
        "Mac의 원격 연결 설정에서 이 기기에 공유한 조직을 확인해 주세요.",
      ],
    },
  },
  {
    name: "failed phone message",
    setup: `import { RemoteOutgoingMessage } from "./components/remote-outgoing-message";
      const item = ${outgoing};`,
    component:
      "<RemoteOutgoingMessage item={item} canRetry canEdit onRetry={() => {}} onEdit={() => {}} onDismiss={() => {}} />",
    en: {
      text: ["Check the attached files.", "Send again", "Back to input", "Cancel sending"],
      labels: ["My message"],
    },
    ko: {
      text: ["첨부 파일을 확인해 주세요.", "다시 보내기", "입력창으로", "전송 취소"],
      labels: ["내 메시지"],
    },
  },
  {
    name: "phone top bar",
    setup: navigation,
    component:
      '<RemoteNavigation theme={theme} data={data} page="artifacts" name="Phone" execute={false} busy={false} onConversation={() => {}} onPage={() => {}} onBot={() => {}} home={home} onLogout={() => {}} />',
    en: { text: ["T2E", "Output"], labels: ["Open menu"] },
    ko: { text: ["티투이", "결과물"], labels: ["메뉴 열기"] },
  },
  {
    name: "phone memory page without a project",
    setup: 'import { RemoteSidePage } from "./components/remote-pages";',
    component: '<RemoteSidePage page="memory" canEdit={false} onSession={() => {}} />',
    en: { text: ["Choose a project first."] },
    ko: { text: ["프로젝트를 먼저 선택해 주세요."] },
  },
  {
    name: "continue on phone card",
    setup: 'import { RemoteSessionCard } from "./components/remote-session-card";',
    component: "<RemoteSessionCard onClose={() => {}} />",
    en: {
      text: [
        "Continue on your phone",
        "Send a message or open an existing chat to get a link to it.",
      ],
      labels: ["Continue on your phone", "Close remote chat info"],
    },
    ko: {
      text: [
        "휴대폰에서 이어가기",
        "메시지를 한 번 보내거나 기존 대화를 열면 이 대화의 링크를 받을 수 있어요.",
      ],
      labels: ["휴대폰에서 이어가기", "원격 대화 안내 닫기"],
    },
  },
  {
    name: "phone output page",
    setup: 'import { RemoteArtifacts } from "./components/remote-artifacts";',
    component: '<RemoteArtifacts projectId="p" canEdit />',
    invoke: (command) => {
      if (command === "project_artifacts") return [];
      if (command === "preview_list")
        return [
          { id: "v1", name: "One", files: ["a"], modified: 0, source: "a", kind: "html" },
          { id: "v2", name: "Two", files: ["a", "b"], modified: 0, source: "b", kind: "html" },
        ];
      return null;
    },
    en: {
      text: [
        "Output",
        "Refresh",
        "Saved previews",
        "1 file",
        "2 files",
        "Open",
        "Update",
        "Remove",
        "No output for this date.",
      ],
      labels: ["Output date"],
    },
    ko: {
      text: [
        "결과물",
        "새로고침",
        "보관한 미리보기",
        "1개 파일",
        "2개 파일",
        "열기",
        "갱신",
        "제거",
        "이 날짜의 결과물이 없습니다.",
      ],
      labels: ["결과물 날짜"],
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
      for (const label of words.labels ?? [])
        assert.ok(
          labels.some((shown) => shown === label || shown?.startsWith(`${label}: `)),
          label,
        );
    });

const drawer = {
  en: [
    "Today",
    "Projects",
    "Creation status",
    "Memory",
    "Deployments",
    "Journal · To-do",
    "Routines",
    "Screen theme",
    "Device",
    "Light",
    "Dark",
    "Phone · View only",
    "Disconnect",
    "To use Today, share all organizations and connect again",
  ],
  ko: [
    "오늘",
    "프로젝트",
    "생성 현황",
    "메모리",
    "배포",
    "일지·할 일",
    "루틴",
    "화면 테마",
    "기기 설정",
    "라이트",
    "다크",
    "Phone · 조회 전용",
    "연결 해제",
    "오늘을 쓰려면 모든 조직을 공유해 다시 연결해 주세요",
  ],
};

for (const language of ["en", "ko"] as const)
  test(`the phone menu drawer speaks the display language (${language})`, async (t) => {
    const view = await renderComponent(t, {
      setup: navigation,
      component:
        '<RemoteNavigation theme={theme} data={data} page="work" name="Phone" execute={false} busy={false} onConversation={() => {}} onPage={() => {}} onBot={() => {}} home={home} onLogout={() => {}} />',
      invoke: () => null,
      language,
    });
    const open = language === "en" ? "Open menu" : "메뉴 열기";
    await view.user.click(view.doc.querySelector(`[aria-label="${open}"]`) as HTMLElement);
    const body = () => view.doc.body.textContent ?? "";
    await view.find(() => drawer[language].every((word) => body().includes(word)), "drawer");
    for (const word of drawer[language]) assert.ok(body().includes(word), word);
  });
