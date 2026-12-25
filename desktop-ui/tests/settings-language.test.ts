import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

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

async function shown(t: TestContext, screen: Screen, language: Language) {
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
  return pool();
}

async function bothLanguages(t: TestContext, screen: Screen, englishOnly = true) {
  const english = await shown(t, screen, "en");
  for (const text of screen.expected.en) assert.ok(english.includes(text), `English: ${text}`);
  if (englishOnly) {
    const leaked = english.split("\n").filter((line) => HANGUL.test(line));
    assert.deepEqual(leaked, []);
  }
  const korean = await shown(t, screen, "ko");
  for (const text of screen.expected.ko) assert.ok(korean.includes(text), `Korean: ${text}`);
}

const noWorkers: Reply = (args) => {
  const request = (args.action as { request: { kind: string } }).request;
  if (request.kind === "discoverHosts") return { hosts: [] };
  if (request.kind === "locations") return [];
  return { addons: [], results: [], jobs: [] };
};

const overlay = {
  settings: {
    enabled: true,
    shortcut: "Alt+Space",
    attachFrontmostWindow: true,
    hudPosition: "top-right",
    windows: [{ appName: "Notes", bundleId: "example.notes", windowTitle: "" }],
    remember: true,
    allowSecretApps: false,
    allowSelf: false,
  },
  remembered: [
    {
      request: "open notes",
      name: "Notes",
      target: "/notes",
      opensApp: true,
      uses: 2,
      usedAt: 1_800_000_000,
    },
  ],
};

test("the Tii Overlay settings follow the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { OverlaySettings } from "./components/overlay-settings";`,
    component: "<OverlaySettings />",
    replies: { overlay_settings: () => overlay },
    ready: { en: "Run list", ko: "실행 목록" },
    expected: {
      en: [
        "Use Tii Overlay",
        "Shortcut to open",
        "Attach window info",
        "Chosen windows",
        "No window title · Attached when this app has one window",
        "Remember and open right away",
        "Notes · App",
        "2 times · ",
        "Clear all",
        "Forget open notes",
        "Remove Notes from the chosen windows",
        "Allow operating Keychain and password apps",
        "Allow operating T2E itself",
      ],
      ko: [
        "티이 오버레이 사용",
        "여는 단축키",
        "창 정보 붙이기",
        "선택한 창",
        "창 제목 없음 · 이 앱의 창이 하나일 때 붙입니다",
        "기억해서 바로 열기",
        "Notes · 앱",
        "2번 · ",
        "모두 지우기",
        "open notes 기억 지우기",
        "Notes 선택 지우기",
        "키체인·암호 앱 조작 허용",
        "티투이 자신 조작 허용",
      ],
    },
  });
});

test("the keep awake control follows the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { EnergyControl } from "./components/energy-control";`,
    component: "<EnergyControl />",
    replies: {
      sleep_settings: () => ({
        settings: { duringWork: true, window: null },
        manual: "off",
        active: "mac",
        localJobs: 2,
        error: null,
      }),
    },
    ready: { en: "Keeping the Mac awake", ko: "Mac만 깨워두는 중" },
    expected: {
      en: [
        "Keep awake",
        "2 running tasks · Stays awake until they end",
        "Working",
        "On",
        "Daily",
        "Off",
        "Keep Mac awake",
        "Keep display on too",
        "Turn off",
        "Mac for 1 hour",
        "Display for 1 hour",
        "Prevents automatic sleep.",
      ],
      ko: [
        "잠자기 방지",
        "실행 중인 작업 2개 · 끝날 때까지 깨워 둬요",
        "작업 중",
        "켜짐",
        "매일",
        "꺼짐",
        "Mac만 깨우기",
        "화면도 켜두기",
        "끄기",
        "Mac만 1시간",
        "화면도 1시간",
        "자동 잠자기를 방지해요.",
      ],
    },
  });
});

test("the privacy mode settings follow the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { HideSettings } from "./components/hide-settings-card";`,
    component: "<HideSettings />",
    ready: { en: "Privacy mode", ko: "화면 가리기" },
    expected: {
      en: [
        "Hides the chosen organizations and bots",
        "Hide now",
        "Turn it on or off any time with ⌘⇧H.",
        "Organizations and bots to hide",
        "Also hide what hidden bots did in other projects",
      ],
      ko: [
        "남에게 화면을 보여 줄 때 선택한 조직과 봇을 화면에서 숨깁니다. 뒤에서 도는 작업은 멈추지 않습니다.",
        "지금 가리기",
        "단축키 ⌘⇧H 로 언제든 켜고 끌 수 있습니다.",
        "가릴 조직과 소속 봇",
        "가린 봇이 다른 프로젝트에서 한 일도 가리기",
      ],
    },
  });
});

test("the schedule time zone settings follow the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { ScheduleTimeZoneSettings } from "./components/schedule-time-zone-settings";`,
    component: "<ScheduleTimeZoneSettings />",
    ready: { en: "Schedule time zone", ko: "예약 시간대" },
    expected: {
      en: [
        "Applies to the repeating routines and bot reports",
        "Schedule organization",
        "IANA time zone",
        "Change all",
        "Fix existing time zones that were set wrong during the upgrade",
      ],
      ko: [
        "선택한 조직의 반복 루틴과 봇 보고에 적용합니다. 예약 요일과 현지 시각은 그대로입니다.",
        "예약 조직",
        "IANA 시간대",
        "일괄 변경",
        "업그레이드할 때 잘못 지정된 기존 시간대 바로잡기",
      ],
    },
  });
});

test("the skill manager follows the display language", async (t) => {
  await bothLanguages(t, {
    setup: `import { SkillManager } from "./components/skill-manager";`,
    component: `<SkillManager org="personal" />`,
    replies: {
      list_skills: () => [],
      skills_list: () => [],
    },
    ready: { en: "Manage skills", ko: "스킬 관리" },
    expected: {
      en: [
        "Global skills apply to every project",
        "Skill runner",
        "Skill scope",
        "Search skills",
        "Add",
        "Refresh",
      ],
      ko: [
        "전역 스킬은 해당 실행기의 모든 프로젝트에 적용됩니다. 프로젝트 스킬은 선택한 폴더에만 적용돼요.",
        "스킬 실행기",
        "스킬 범위",
        "스킬 검색",
        "추가",
        "새로고침",
      ],
    },
  });
});

test("the cloud server settings follow the display language", async (t) => {
  await bothLanguages(
    t,
    {
      setup: `import { ServerSettings } from "./components/server-settings";`,
      component: "<ServerSettings />",
      replies: {
        jobs_control: noWorkers,
        connector_catalog: () => [],
        vault_accounts: () => [],
        artifact_library: () => [],
      },
      ready: { en: "Cloud server (optional)", ko: "클라우드 서버 (선택)" },
      expected: {
        en: [
          "Without it, everything runs on this Mac.",
          "Organization to connect the cloud server to",
          "No connected cloud servers.",
          "Connect a new cloud server",
          "Cloud server name",
          "SSH host alias",
          "A Host alias defined in ~/.ssh/config",
          "Connect cloud server",
        ],
        ko: [
          "연결하지 않아도 모든 일은 이 Mac에서 돕니다. 클라우드 서버는 Mac이 꺼져 있을 때 상시 루틴과 애드온을 대신 돌립니다.",
          "클라우드 서버를 연결할 조직",
          "연결된 클라우드 서버가 없어요.",
          "새 클라우드 서버 연결",
          "클라우드 서버 이름",
          "SSH 호스트 별칭",
          "~/.ssh/config 에 정의된 Host 별칭",
          "클라우드 서버 연결",
        ],
      },
    },
    false,
  );
});

test("the always-on routine and add-on places follow the display language", async (t) => {
  await bothLanguages(
    t,
    {
      setup: `import { WorkerLocations } from "./components/worker-locations";`,
      component: `<WorkerLocations org="personal" />`,
      replies: { jobs_control: noWorkers },
      ready: { en: "Routines that run without AI", ko: "AI 없이 도는 루틴과 상시 애드온" },
      expected: {
        en: [
          "Make a scheduled routine",
          "Action",
          "Journal entry",
          "Look up the current browser site",
          "Entry",
          "Start time",
          "Repeat every (minutes)",
          "Save routine",
          "Install an add-on that handles journal events to turn it on here.",
          "Refresh results",
        ],
        ko: [
          "예약 루틴 만들기",
          "동작",
          "일지 기록",
          "현재 브라우저 사이트 조회",
          "기록",
          "시작 시각",
          "반복 간격(분)",
          "루틴 저장",
          "일지 이벤트를 처리하는 애드온을 설치하면 여기서 켤 수 있어요.",
          "결과 새로고침",
        ],
      },
    },
    false,
  );
});
