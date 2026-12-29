import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";
import { addOrganization, emptyDirectory } from "../src/features/organizations/policy.ts";

type Language = "en" | "ko";
type Reply = (args: Record<string, unknown>) => unknown;
type Screen = {
  component: string;
  setup?: string;
  replies?: Record<string, Reply>;
  ready: Record<Language, string>;
  expected: Record<Language, string[]>;
};

const HANGUL = /[\uac00-\ud7a3]/u;
const SHOWN = ["aria-label", "placeholder", "title"];
const KOREAN_NAMES = new Set(["한국어"]);
const directory = () => {
  const dir = addOrganization(emptyDirectory(), "work", "Work");
  dir.current = "personal";
  return dir;
};
const empty = { projects: [], sessions: [], bots: [], approvals: [] };

async function render(t: TestContext, screen: Screen, language: Language) {
  const view = await renderComponent(t, {
    language,
    setup: `
      import { setOrganizations } from "./lib/orgs";
      setOrganizations([{ id: "personal", name: "Personal" }, { id: "work", name: "Work" }]);
      ${screen.setup ?? ""}
    `,
    component: screen.component,
    invoke: async (command: string, args: Record<string, unknown>) => {
      if (command === "plugin:event|listen") return 1;
      if (command === "read_profile_section")
        return args.section === "organizations" ? directory() : null;
      if (command === "workspace_query") return empty;
      const reply = screen.replies?.[command];
      return reply ? reply(args ?? {}) : null;
    },
  });
  const pool = () => {
    const attributes = [...view.doc.querySelectorAll("*")].flatMap((node) =>
      SHOWN.map((name) => node.getAttribute(name) ?? ""),
    );
    return [view.doc.body.textContent ?? "", ...attributes].join("\n");
  };
  await view.find(() => pool().includes(screen.ready[language]), screen.ready[language]);
  return { view, pool };
}

async function bothLanguages(t: TestContext, screen: Screen) {
  const english = (await render(t, screen, "en")).pool();
  for (const text of screen.expected.en) assert.ok(english.includes(text), `English: ${text}`);
  let cleaned = english;
  for (const name of KOREAN_NAMES) cleaned = cleaned.replaceAll(name, "");
  const leaked = cleaned.split("\n").filter((line) => HANGUL.test(line));
  assert.deepEqual(leaked, []);
  const korean = (await render(t, screen, "ko")).pool();
  for (const text of screen.expected.ko) assert.ok(korean.includes(text), `Korean: ${text}`);
}

const addon = {
  id: "weather-1",
  revision: 1,
  origin: "git:https://example.invalid/weather",
  bundle: {
    manifest: {
      kind: "addon",
      packageId: "example.weather",
      name: "Weather",
      version: "1.0.0",
      panels: [{ id: "main", title: "Forecast", entry: "view.json" }],
      settings: [{ key: "city", label: "City", kind: "string", default: "Seoul" }],
    },
    files: {},
  },
};

test("the add-on manager follows the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { AddonsManager } from "./features/addons/AddonsManager";`,
    component: "<AddonsManager />",
    replies: {
      artifact_library: () => [addon],
      artifact_market: () => ({ packages: [] }),
    },
    ready: { en: "Open Forecast", ko: "Forecast 열기" },
    expected: {
      en: [
        "Installed add-ons",
        "Extra screens and action modules installed in this profile.",
        "Git · https://example.invalid/weather",
        "Open Forecast",
        "Add-on settings",
        "Recommended list and manual install",
        "Refresh recommended list",
        "No add-ons or connectors listed yet.",
        "Install from a Git address or local folder",
        "Installs after you check what changes on the permission review card.",
        "Check repository",
        "Open folder",
      ],
      ko: [
        "설치한 애드온",
        "현재 프로필에 설치된 확장 화면과 동작 모듈입니다.",
        "Forecast 열기",
        "애드온 설정",
        "추천 목록 및 직접 설치",
        "추천 목록 새로고침",
        "아직 등재된 애드온이나 커넥터가 없어요.",
        "Git 주소 · 로컬 폴더로 직접 설치",
        "사전 권한 검토 카드에서 변경 범위를 확인한 뒤 설치합니다.",
        "저장소 확인",
        "폴더 열기",
      ],
    },
  });
});

test("the add-on block in chat follows the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { ChatAddonBlock } from "./features/addons/ChatAddonBlock";`,
    component: `<><ChatAddonBlock source='{"addon":"x","view":1}' /><ChatAddonBlock source='{"addon":"Missing","view":{"type":"list","items":["a"]}}' /></>`,
    replies: { artifact_library: () => [] },
    ready: {
      en: "The Missing add-on is not installed, so the block is not shown.",
      ko: "Missing 애드온이 설치되어 있지 않아 블록을 표시하지 않았어요.",
    },
    expected: {
      en: [
        "Check the add-on block format.",
        "The Missing add-on is not installed, so the block is not shown.",
      ],
      ko: [
        "애드온 블록 형식을 확인해 주세요.",
        "Missing 애드온이 설치되어 있지 않아 블록을 표시하지 않았어요.",
      ],
    },
  });
});

const job = (id: string, state: string, created: number) => ({
  id,
  org: "personal",
  sessionId: "s1",
  state,
  prompt: `Prompt ${id}`,
  engine: "engine",
  model: "model",
  title: "Title",
  created,
  saved: true,
});

test("the creation progress list follows the display language", async (t) => {
  const now = 1_800_000_000;
  await bothLanguages(t, {
    setup: `
      import { Progress } from "./features/creative/Progress";
      Date.now = () => ${now * 1000};
      const rows = [
        ${JSON.stringify(job("a", "queued", now))},
        ${JSON.stringify(job("b", "blocked", now - 2 * 86400))},
        ${JSON.stringify(job("c", "running", now - 3 * 3600))},
      ];
      window.rows = rows;
    `,
    component: "<Progress rows={window.rows} />",
    ready: { en: "Cancel before sending", ko: "보내기 전 취소" },
    expected: {
      en: [
        "Progress",
        "Waiting 1, Creating 1, Needs attention 1",
        "Waiting · Prompt a",
        "Just now",
        "2 days ago",
        "3 hr ago",
        "Cancel before sending",
        "Check result again",
        "OK",
      ],
      ko: [
        "진행 현황",
        "대기 1, 만드는 중 1, 확인 필요 1",
        "대기 · Prompt a",
        "방금",
        "2일 전",
        "3시간 전",
        "보내기 전 취소",
        "결과 다시 확인",
        "확인",
      ],
    },
  });
});

test("the creation status panel follows the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { GenerationPanel } from "./features/creative/Studio";`,
    component: `<GenerationPanel thread="" />`,
    replies: {
      creative_action: () => [],
      creative_index: (args) => ({
        items: [],
        total: 0,
        unavailable: args.organization === "personal" ? ["Old"] : [],
      }),
    },
    ready: {
      en: "Project that cannot be opened · Old",
      ko: "열 수 없는 프로젝트 · Old",
    },
    expected: {
      en: [
        "Creation status",
        "This chat",
        "All chats",
        "Asset organization",
        "All organizations",
        "Finished results",
        "Search assets",
        "Asset type",
        "All types",
        "Project that cannot be opened · Old",
      ],
      ko: [
        "생성 현황",
        "이 대화",
        "모든 대화",
        "소재 조직",
        "모든 조직",
        "완성된 결과",
        "소재 검색",
        "소재 종류",
        "모든 종류",
        "열 수 없는 프로젝트 · Old",
      ],
    },
  });
});

test("the GitHub account settings follow the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { GitProfileSettings } from "./features/organizations/GitProfileSettings";`,
    component: "<GitProfileSettings />",
    ready: { en: "GitHub work account", ko: "GitHub 작업 계정" },
    expected: {
      en: [
        "GitHub work account",
        "Connect the GitHub account each organization uses for commits, pull requests and repository sign-in.",
        "Work · Not connected",
        "Uses the default macOS Git settings.",
        "Connect Work",
        "Connect",
      ],
      ko: [
        "GitHub 작업 계정",
        "조직별로 커밋·PR·저장소 인증에 쓸 GitHub 계정을 연결합니다.",
        "Work · 연결 안 됨",
        "기본 macOS Git 설정을 사용합니다.",
        "Work 연결",
      ],
    },
  });
});

test("the GitHub sign-in buttons follow the language they are given", async (t) => {
  for (const language of ["en", "ko"] as const) {
    const { pool } = await render(
      t,
      {
        setup: `import { GitHubLogin } from "./features/organizations/GitHubLogin";`,
        component: `<GitHubLogin org="work" language="${language}" busy={false} onBusy={() => {}} onConnected={async () => {}} />`,
        replies: { gh_accounts: () => ["octo"] },
        ready: { en: "Connect @octo", ko: "@octo 연결" },
        expected: { en: [], ko: [] },
      },
      language,
    );
    const shown = pool();
    const expected =
      language === "en"
        ? ["Connect @octo", "Sign in with another account"]
        : ["@octo 연결", "다른 계정으로 로그인"];
    for (const text of expected) assert.ok(shown.includes(text), `${language}: ${text}`);
  }
});

test("the Git actions card follows the language it is given", async (t) => {
  const overview = {
    head: "abc",
    organization: "work",
    project: "p",
    branch: "",
    branches: ["main"],
    remote: null,
    rebasing: false,
  };
  for (const language of ["en", "ko"] as const) {
    const { view, pool } = await render(
      t,
      {
        setup: `import { GitCards } from "./features/organizations/GitCards";`,
        component: `<GitCards thread="s1" language="${language}" />`,
        replies: { project_git_action: () => overview },
        ready: { en: "Git actions", ko: "Git 작업" },
        expected: { en: [], ko: [] },
      },
      language,
    );
    const button = [...view.doc.querySelectorAll("button")].find((node) =>
      ["Git actions", "Git 작업"].includes(node.textContent ?? ""),
    );
    const act = (
      view.doc.defaultView as unknown as { flush: (work: () => Promise<void>) => Promise<void> }
    ).flush;
    await act(async () => button?.click());
    const ready = language === "en" ? "Detached HEAD" : "분리된 HEAD";
    await view.find(() => pool().includes(ready), ready);
    const expected =
      language === "en"
        ? ["Base branch", "Choose branch", "Commit message", "Review rebase", "Review amend"]
        : ["기준 브랜치", "브랜치 선택", "커밋 메시지", "리베이스 검토", "커밋 수정 검토"];
    for (const text of expected) assert.ok(pool().includes(text), `${language}: ${text}`);
  }
});

test("the connection guide steps follow the guide language", async (t) => {
  for (const language of ["en", "ko"] as const) {
    const { pool } = await render(
      t,
      {
        setup: `
          import { GuideActions, GuideStepper } from "./features/onboarding/GuideStepper";
          import { Button } from "./components/ui/button";
          window.Button = Button;
        `,
        component: `<><GuideStepper step={4} language="${language}" /><GuideActions button={window.Button} step={4} language="${language}" busy={false} disabled={false} paired={false} ready={false} go={() => {}} connect={() => {}} onContinueLanguage={() => {}} finish={() => {}} /></>`,
        ready: { en: "Git profile (optional)", ko: "Git 프로필 (선택)" },
        expected: { en: [], ko: [] },
      },
      language,
    );
    const expected =
      language === "ko"
        ? [
            "Git 프로필 (선택)",
            "GitHub에 로그인하거나 이 조직에서 쓸 Git 작성자를 추가하세요.",
            "이전",
            "나중에 연결",
          ]
        : [
            "Git profile (optional)",
            "Sign in to GitHub or add a Git author for this organization.",
            "Back",
            "Maybe later",
          ];
    for (const text of expected) assert.ok(pool().includes(text), `${language}: ${text}`);
  }
});
