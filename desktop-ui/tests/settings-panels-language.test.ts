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
  englishOnly?: boolean;
};

const HANGUL = /[\uac00-\ud7a3]/u;
const SHOWN = ["aria-label", "placeholder", "title"];
const directory = () => {
  const dir = addOrganization(emptyDirectory(), "work", "Work");
  dir.current = "personal";
  return dir;
};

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
  if (screen.englishOnly !== false) {
    const leaked = english.split("\n").filter((line) => HANGUL.test(line));
    assert.deepEqual(leaked, []);
  }
  const korean = (await render(t, screen, "ko")).pool();
  for (const text of screen.expected.ko) assert.ok(korean.includes(text), `Korean: ${text}`);
}

const FAR = 4_102_444_800;

test("the remote access settings follow the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { RemoteSettings } from "./components/remote-settings";`,
    component: "<RemoteSettings />",
    replies: {
      remote_control: () => ({
        url: "https://phone.invalid",
        pendingCodeId: null,
        restoreOnLaunch: true,
        devices: [
          { id: "1", name: "Phone", organizations: ["personal"], writable: false, expires: FAR },
        ],
      }),
      workspace_query: () => ({ projects: [], sessions: [], bots: [], approvals: [] }),
    },
    ready: { en: "Phone", ko: "Phone" },
    expected: {
      en: [
        "Remote access status",
        "Connected · Tailscale",
        "Turn on remote access",
        "Copy remote address",
        "Start remote access when the app opens",
        "When the app opens again, remote access turns back on at the same address.",
        "Make a code for a new device",
        "Organizations to share",
        "Allow running tasks",
        "Off means view only. On lets remote devices request and approve tasks.",
        "One-time pairing code",
        "Choose the organizations to share above to make a code.",
        "Get a code",
        "Connected devices",
        "View only · Personal · Whole organization · Until ",
        "(extended when used)",
        "Disconnect",
      ],
      ko: [
        "원격 접속 상태",
        "연결됨 · Tailscale",
        "원격 연결 활성화",
        "원격 주소 복사",
        "앱을 열 때 원격 연결 자동 시작",
        "앱을 다시 열면 같은 주소로 원격 연결을 다시 켜요.",
        "새 기기 연결 코드 만들기",
        "공유할 조직",
        "작업 실행 허용",
        "끄면 조회 전용, 켜면 원격에서 작업 요청과 승인이 가능합니다.",
        "1회용 페어링 코드",
        "위에서 공유할 조직을 선택하면 코드를 만들 수 있어요.",
        "코드 발급",
        "연결된 기기",
        "조회 전용 · Personal · 조직 전체 · ",
        "까지 (사용 시 자동 연장)",
        "연결 해제",
      ],
    },
  });
});

test("the accounts and vault panel follows the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { VaultPanel } from "./components/vault-panel";`,
    component: `<VaultPanel org="personal" onOpenBrowser={() => {}} />`,
    replies: {
      connector_catalog: () => [
        {
          schemaVersion: 1,
          id: "sample",
          name: "Sample",
          adapter: "browser",
          url: "https://sample.invalid",
          capabilities: ["read"],
        },
      ],
      vault_control: () => ({ initialized: true, locked: false, count: 3 }),
    },
    ready: { en: "Encrypted items: 3", ko: "암호화 저장 3개" },
    expected: {
      en: [
        "T2E encrypted vault",
        "Lock",
        "The keychain protects only the vault key.",
        "Add",
        "Manage sign-ins",
        "Archived items",
        "Search accounts and vault",
        "Search by name or service",
        "No accounts yet. Add one, or find existing sign-ins in Manage sign-ins.",
      ],
      ko: [
        "티투이 암호화 금고",
        "잠그기",
        "키체인은 금고 열쇠 하나만 보호해요. 일반 사용 중에는 승인 창을 띄우지 않아요. 이 설정은 모든 계정 태그에 적용돼요.",
        "추가",
        "로그인 관리",
        "보관한 항목",
        "계정·금고 검색",
        "이름 또는 서비스 검색",
        "등록된 계정이 없어요. 추가하거나 로그인 관리에서 기존 로그인을 찾아보세요.",
      ],
    },
  });
});

test("a saved vault account card follows the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { VaultAccountCard } from "./components/vault-account-card";`,
    component: `<VaultAccountCard
      account={{ id: "a", org: "personal", service: "sample", label: "Main", identity: "", scope: "team-a", kind: "api-key", hasSecret: true, archived: false }}
      result={{ rows: [], note: "Checked", checkedAt: "" }}
      busy={false}
      canQuery
      onEdit={() => {}}
      onQuery={() => {}}
      onArchive={() => {}}
    />`,
    ready: { en: "Lookup worked", ko: "조회 확인" },
    expected: {
      en: [
        "No account details",
        "Scope: team-a",
        "Edit account",
        "Look up with this account",
        "Archive",
        "Nothing found. Check the account's permissions and scope.",
      ],
      ko: [
        "계정 정보 미입력",
        "범위: team-a",
        "계정 수정",
        "계정으로 조회",
        "보관",
        "조회된 항목이 없습니다. 계정 권한과 범위를 확인하세요.",
      ],
    },
  });
});

test("the key entry form follows the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { SecretEntry } from "./components/secret-entry";`,
    component: `<SecretEntry org="personal" active />`,
    replies: { connector_catalog: () => [] },
    ready: { en: "Add a key", ko: "키 등록" },
    expected: {
      en: [
        "Keys are saved in the T2E encrypted vault on this Mac.",
        "They are never passed to chats or agents.",
        "How to add a key",
        "Enter manually",
        "Import from file",
        "Service",
        "Key service",
        "Account name",
        "e.g. Personal MiniMax",
        "API key",
        "Paste it here",
        "Save in vault",
      ],
      ko: [
        "키는 이 Mac의 티투이 암호화 금고에 저장해요.",
        "대화나 에이전트에는 전달하지 않아요.",
        "키 등록 방식",
        "직접 입력",
        "파일에서 가져오기",
        "서비스",
        "키 서비스",
        "계정 이름",
        "예: 개인용 MiniMax",
        "API 키",
        "여기에 붙여넣으세요",
        "금고에 저장",
      ],
    },
  });
});

test("the AI connection panel follows the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { ProviderPanel } from "./components/provider-panel";`,
    component: `<ProviderPanel org="personal" onVault={() => {}} />`,
    replies: { connector_catalog: () => [], vault_accounts: () => [], read_app_data: () => [] },
    ready: { en: "AI connections", ko: "AI 연결" },
    expected: {
      en: [
        "Links a connector's run method to a vault account.",
        "Manage keys",
        "Add connection",
        "AI connection to use",
      ],
      ko: [
        "커넥터의 실행 방식과 금고 계정을 연결합니다. 키 원문은 이 설정에 저장되지 않아요.",
        "키 관리",
        "연결 추가",
        "사용할 AI 연결",
      ],
    },
  });
});

test("the organizations and Chrome profiles follow the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { OrganizationManager } from "./components/organization-manager";`,
    component: "<OrganizationManager />",
    englishOnly: false,
    replies: {
      chrome_link_settings: () => ({
        profiles: [
          {
            org: "work",
            profileId: "Default",
            paused: false,
            label: "Default",
            profileName: "Main",
            account: null,
          },
        ],
        defaultProfile: null,
        organizations: {},
      }),
      workspace_query: () => [],
      gh_accounts: () => [],
    },
    ready: { en: "Chrome profiles (by organization)", ko: "Chrome 프로필 (조직별 연결)" },
    expected: {
      en: [
        "Organizations and default project folders",
        "Set each organization's color and the default folder for its new projects.",
        "New organization",
        "Edit Work",
        "Connect several Chrome profiles for each organization.",
        "1 connected",
        "Not connected",
        "★ Default for links",
        "Connected",
        "Disconnect Main",
        "Add profile",
        "No connected Chrome profiles.",
        "Default profile for chats without an organization",
        "Used to open links with no organization, such as from Today.",
        "Links without an organization Chrome profile",
      ],
      ko: [
        "조직 및 기본 프로젝트 폴더",
        "조직별로 색상과 새 프로젝트가 저장될 기본 폴더를 정합니다.",
        "새 조직",
        "Work 편집",
        "조직별로 여러 크롬 프로필을 연결합니다. 채팅에서 따로 언급하지 않으면 ★ 기본 링크용 프로필로 열립니다.",
        "1개 연결됨",
        "연결 없음",
        "★ 기본 링크용",
        "연결됨",
        "Main 연결 해제",
        "프로필 추가",
        "연결된 Chrome 프로필이 없어요.",
        "조직이 없는 대화의 기본 프로필",
        "오늘(Today) 등 특정 조직이 지정되지 않은 링크를 열 때 사용합니다.",
        "조직이 없는 링크 Chrome 프로필",
      ],
    },
  });
});

const profiles = {
  nodeFound: true,
  providers: {
    claude: {
      installed: false,
      activeProfileId: "home",
      profiles: [
        {
          id: "home",
          runner: "claude",
          label: "Home",
          accountHint: "home@example.test",
          orgId: null,
          isActive: true,
          connected: false,
        },
      ],
    },
    codex: { installed: false, activeProfileId: "", profiles: [] },
    gemini: { installed: false, activeProfileId: "", profiles: [] },
  },
};

test("the AI runner, model and provider settings follow the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { AgentProviderSettings } from "./components/agent-provider-settings";`,
    component: `<AgentProviderSettings
      models={{ claude: { model: "opus", effort: "" }, codex: { model: "", effort: "" }, gemini: { model: "", effort: "" } }}
      onChangeModel={() => {}}
    />`,
    replies: {
      runner_profiles_status: () => profiles,
      model_catalog: () => [{ id: "opus", name: "Opus", description: "", efforts: ["high"] }],
    },
    ready: { en: "Isolated profiles", ko: "격리 프로필" },
    expected: {
      en: [
        "AI runners and account profiles",
        "Choose AI runner",
        "Claude Code · 1",
        "Uses its own sign-in home, separate from terminal sign-ins.",
        "+ Add profile",
        "Could not find the Claude Code CLI on this Mac. Install the CLI to sign in.",
        "In use",
        "Sign-in needed",
        "Sign in",
        "Edit",
        "Delete Home",
        "Default model and effort",
        "Choose model",
        "Choose effort",
        "Custom LLM providers",
        "No custom providers yet.",
        "Display name",
        "Protocol",
        "Vault key alias (optional for local)",
        "Supported features",
        "Add custom provider",
        "Models by task tier (model tier table)",
        "Preset",
        "No bot uses this preset.",
        "Preset to edit",
        "New preset",
        "Duplicate",
        "Tier",
        "Preferred AI",
        "Reset to defaults",
      ],
      ko: [
        "AI 실행기 및 계정 프로필",
        "AI 실행기 선택",
        "Claude Code · 1개",
        "외부 터미널 로그인과 분리된 전용 인증 홈을 사용합니다.",
        "+ 프로필 추가",
        "이 Mac에서 Claude Code CLI를 찾지 못했어요. CLI 설치 후 로그인할 수 있어요.",
        "사용 중",
        "로그인 필요",
        "로그인",
        "편집",
        "Home 삭제",
        "기본 모델 및 에포트",
        "모델 선택",
        "에포트 선택",
        "커스텀 LLM 제공자",
        "등록된 커스텀 제공자가 없어요.",
        "표시 이름",
        "프로토콜",
        "Vault 키 별칭 (로컬은 선택)",
        "지원 기능",
        "커스텀 제공자 추가",
        "작업 등급별 모델 배정 (모델 등급표)",
        "프리셋",
        "이 프리셋을 쓰는 봇이 없어요.",
        "고칠 프리셋",
        "새 프리셋",
        "복제",
        "등급",
        "우선 AI",
        "기본값으로 되돌리기",
      ],
    },
  });
});

test("the composer runner and profile picker follows the display language", async (t) => {
  for (const language of ["en", "ko"] as const) {
    const { view, pool } = await render(
      t,
      {
        setup: `import { ProviderProfileSelect } from "./components/provider-profile-select";`,
        component: `<ProviderProfileSelect provider="claude" onChangeProvider={() => {}} onFollowTable={() => {}} />`,
        replies: { runner_profiles_status: () => profiles },
        ready: { en: "Runner: Claude Code", ko: "실행기: Claude Code" },
        expected: { en: [], ko: [] },
      },
      language,
    );
    const trigger = view.doc.querySelector(".provider-profile-trigger") as HTMLElement;
    await view.user.click(trigger);
    const expected = {
      en: [
        "Runners and profiles",
        "Sign-in needed",
        "Active",
        "Go back to the tier table",
        "Add profile · Manage sign-ins…",
      ],
      ko: [
        "실행기 및 프로필",
        "로그인 필요",
        "활성",
        "등급표대로 되돌리기",
        "프로필 추가 · 로그인 관리…",
      ],
    }[language];
    await view.find(() => pool().includes(expected[0]), expected[0]);
    for (const text of expected) assert.ok(pool().includes(text), `${language}: ${text}`);
  }
});

test("the runner sign-in card follows the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { RunnerProfileLoginCard } from "./components/runner-profile-login";`,
    component: `<RunnerProfileLoginCard
      provider="claude"
      login={{ id: "l", profileId: "home", state: "needs_code" }}
      code=""
      safeUrl="https://sign-in.invalid"
      setCode={() => {}}
      onCancel={() => {}}
    />`,
    ready: {
      en: "Enter the verification code shown in the browser below.",
      ko: "브라우저에 표시된 인증 코드를 아래에 입력해 주세요.",
    },
    expected: {
      en: ["Verification code", "Paste the verification code", "Confirm", "Open link", "Cancel"],
      ko: ["인증 코드", "인증 코드 붙여넣기", "확인", "링크 열기", "취소"],
    },
  });
});

test("the organization tag picker follows the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { OrganizationTagSelect } from "./components/organization-tag-select";`,
    component: `<OrganizationTagSelect value="personal" onChange={() => {}} allowAll allowCreate />`,
    ready: { en: "Organization tag", ko: "조직 태그" },
    expected: { en: ["Organization tag"], ko: ["조직 태그"] },
  });
});

for (const [name, component, en, ko] of [
  [
    "ConnectorPanel",
    '<ConnectorPanel org="all" onOpenBrowser={() => {}} onAccounts={() => {}} />',
    ["Search connectors", "Accounts & vault", "All connections"],
    ["커넥터 검색", "계정·금고", "모든 연결"],
  ],
  [
    "ChatConnectorDraft",
    '<ChatConnectorDraft id="demo" canExecute={false} />',
    ["Connector preview"],
    ["커넥터 미리보기"],
  ],
  [
    "ConnectorImport",
    "<ConnectorImport onImported={() => {}} />",
    ["Import definitions"],
    ["정의 가져오기"],
  ],
  [
    "ConnectorAccount",
    '<ConnectorAccount service="telegram" org="all" />',
    ["Choose an organization before connecting an account."],
    ["연결할 조직을 선택한 뒤 계정을 연결해 주세요."],
  ],
  [
    "LocalConnector",
    '<><LocalConnector service="git-profiles" org="all"/><LocalConnector service="system" org="all"/></>',
    ["Git profiles", "System status", "Check status"],
    ["Git 프로필", "시스템 상태", "상태 확인"],
  ],
  [
    "FigmaConnectionPanel",
    "<FigmaConnectionPanel />",
    ["Agent connection", "Check connection", "Sign in"],
    ["에이전트 연결", "연결 상태 확인", "로그인"],
  ],
  [
    "ChatTelegram",
    '<ChatTelegram org="personal" canExecute={false} />',
    ["You can connect Telegram in a chat in the Mac app."],
    ["텔레그램 연결은 Mac 앱의 대화에서 할 수 있어요."],
  ],
] as const) {
  test(`remaining copy in ${name} follows the display language`, async (t) => {
    const path = name
      .replace(/([a-z])([A-Z])/gu, "$1-$2")
      .toLowerCase()
      .replace("-panel", name === "FigmaConnectionPanel" ? "" : "-panel")
      .replace("chat-", "chat-blocks/");
    await bothLanguages(t, {
      setup: `import { ${name} } from "./components/${path}";`,
      component,
      replies: {
        connector_catalog: () => [
          {
            id: "gh",
            name: "GitHub",
            adapter: "browser",
            url: "https://example.test",
            capabilities: [],
          },
        ],
        artifact_list: () => [],
      },
      ready: { en: en[0], ko: ko[0] },
      expected: { en: [...en], ko: [...ko] },
    });
  });
}
