import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { registeredCommands } from "../../scripts/desktop-commands.mjs";
import { argumentContracts } from "../../scripts/tauri-arguments.mjs";
import { buildUi as build } from "../support/ui.mjs";
import { ui } from "./addon-helpers.mjs";
import { mountDesktop } from "./dom-fixture.mjs";

const contracts = await argumentContracts();
const nativeCommands = registeredCommands(
  readFileSync(new URL("../../src-tauri/src/main.rs", import.meta.url), "utf8"),
);

const bundlePromise = build({
  stdin: {
    contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { Toaster } from "./desktop-ui/src/components/ui/toast";
      import { ProviderProfileSelect } from "./desktop-ui/src/components/provider-profile-select";
      import { ModelSettings } from "./desktop-ui/src/components/model-settings";
      import { SettingsPanel } from "./desktop-ui/src/components/settings-panel";
      import { SubscriptionLimits } from "./desktop-ui/src/components/subscription-limits";
      import { McpPanel } from "./desktop-ui/src/components/mcp-panel";
      import { FigmaConnectionPanel } from "./desktop-ui/src/components/figma-connection";
      import { setHide } from "./desktop-ui/src/lib/hide-mode";
      import { signals } from "./desktop-ui/src/lib/signals";

      function Harness() {
        const [selection, setSelection] = React.useState({ model: "opus", effort: "" });
        const [settingsTab, setSettingsTab] = React.useState("agents");
        const [navigatedTab, setNavigatedTab] = React.useState("");
        const [showPanels, setShowPanels] = React.useState(false);
        signals.settingsTab.useOn((tab) => {
          setNavigatedTab(tab);
          setSettingsTab(tab);
        });
        return (
          <div>
            <output data-navigated-tab="">{navigatedTab}</output>
            <button type="button" data-hide-company="" onClick={() => setHide({ on: true, orgs: ["company"] })}>
              hide-company
            </button>
            <button type="button" data-show-panels="" onClick={() => setShowPanels(true)}>
              show-panels
            </button>
            <div data-composer-area="">
              <ProviderProfileSelect provider="claude" onChangeProvider={() => {}} />
              <ModelSettings
                compact
                provider="claude"
                model={selection.model}
                effort={selection.effort}
                onChange={setSelection}
              />
            </div>
            <SettingsPanel initialTab={settingsTab} />
            <SubscriptionLimits />
            {showPanels && (
              <>
                <McpPanel scope="personal:project:proj-1" active />
                <FigmaConnectionPanel />
              </>
            )}
            <Toaster />
          </div>
        );
      }

      createRoot(document.getElementById("root")).render(<Harness />);
    `,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  alias: { "@": resolve("desktop-ui/src") },
  bundle: true,
  write: false,
  format: "iife",
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env.MODE": '"test"' },
}).then((result) => result.outputFiles[0].text);

function checkedInvoke(handler) {
  return async (command, args) => {
    assert.ok(nativeCommands.has(command), `Unregistered command: ${command}`);
    const missing = (contracts.get(command) ?? []).filter(
      (k) => args?.[k] === undefined || args[k] === null,
    );
    assert.deepEqual(missing, [], `${command} missing args: ${missing.join(", ")}`);
    return handler(command, args);
  };
}

async function chooseOption(view, h, label, optionText, scope = view.doc) {
  const trigger = await view.find(
    () => scope.querySelector(`[role="combobox"][aria-label="${label}"]:not([data-disabled])`),
    `${label} combobox`,
  );
  h.key(trigger, "Enter");
  const item = await view.find(
    () =>
      [...view.doc.querySelectorAll('[role="option"]')].find((el) =>
        el.textContent.includes(optionText),
      ),
    `${optionText} option`,
  );
  item.click();
}

test("input-bar switcher shows active profile, switches manually, invalidates model catalog, and opens the AI · Profiles settings", async () => {
  const code = await bundlePromise;
  const profiles = {
    claude: [
      {
        id: "prof_claude_default",
        runner: "claude",
        label: "기본",
        accountHint: "home@example.test",
        orgId: null,
        isActive: true,
        connected: true,
      },
      {
        id: "prof_claude_work",
        runner: "claude",
        label: "회사",
        accountHint: "work@example.test",
        orgId: "work",
        isActive: false,
        connected: true,
      },
    ],
  };
  let claudeCatalogCalls = 0;
  const activateCalls = [];
  const baseProviders = (override = {}) => ({
    claude: {
      installed: true,
      activeProfileId: profiles.claude.find((p) => p.isActive).id,
      profiles: profiles.claude.map((p) => ({ ...p })),
    },
    codex: { installed: false, activeProfileId: "prof_codex_default", profiles: [] },
    gemini: { installed: false, activeProfileId: "prof_gemini_default", profiles: [] },
    ...override,
  });

  const view = mountDesktop(
    code,
    {
      invoke: checkedInvoke((command, args) => {
        if (command === "runner_profiles_status") {
          return { nodeFound: true, providers: baseProviders() };
        }
        if (command === "model_catalog") {
          if (args.provider === "claude") claudeCatalogCalls += 1;
          const active = profiles.claude.find((p) => p.isActive);
          return [
            {
              id: active.id === "prof_claude_work" ? "opus-work" : "opus",
              name: active.id === "prof_claude_work" ? "Work Opus" : "Opus",
              description: "",
              efforts: ["high"],
            },
          ];
        }
        if (command === "runner_profile_activate") {
          activateCalls.push(args);
          for (const p of profiles.claude) p.isActive = p.id === args.profileId;
          return { ...profiles.claude.find((p) => p.id === args.profileId) };
        }
        if (command === "usage_refresh_quota") {
          const active = profiles[args.runner]?.find((p) => p.isActive);
          return {
            subscription: {
              profileId: active?.id ?? "",
              profileLabel: active?.label ?? "기본",
              accountHint: active?.accountHint ?? "",
              rateLimitsByLimitId: {},
            },
          };
        }
        if (command === "desktop_pet_state") return { enabled: false };
        if (command === "read_app_data") return {};
        return null;
      }),
    },
    { events: true },
  );

  try {
    const h = ui(view);
    const trigger = await view.find(
      () =>
        view.doc.querySelector(
          '[data-composer-area] .provider-profile-trigger[aria-description="기본"]',
        ),
      "compact trigger shows active profile label",
    );
    assert.ok(trigger.querySelector('[data-slot="avatar-badge"]'));
    const model = view.doc.querySelector("[data-composer-area] .composer-model-trigger");
    assert.ok(model.textContent.includes("Opus"));
    const beforeSwitchCalls = claudeCatalogCalls;
    assert.ok(beforeSwitchCalls >= 1);

    await view.find(
      () =>
        view.doc
          .querySelector('section[aria-label="Claude Code 구독 사용량"]')
          ?.textContent.includes("프로필: 기본 (home@example.test)"),
      "subscription limits displays active profile",
    );

    trigger.click();
    const work = await view.find(
      () =>
        [...view.doc.querySelectorAll('[aria-label="실행기 및 프로필"] button')].find(
          (b) => b.textContent.includes("회사") && b.textContent.includes("work@example.test"),
        ),
      "work profile inside runner picker",
    );
    work.click();
    await view.find(
      () =>
        trigger.getAttribute("aria-description") === "회사" &&
        trigger.getAttribute("aria-expanded") === "false",
      "trigger updated to 회사",
    );
    assert.equal(activateCalls.length, 1);
    assert.equal(activateCalls[0].profileId, "prof_claude_work");
    await view.find(
      () => claudeCatalogCalls > beforeSwitchCalls,
      "model catalog invalidated and refetched after profile switch",
    );
    await view.find(
      () =>
        !view.doc.querySelector('[aria-label="실행기 및 프로필"]') &&
        view.doc.activeElement === trigger,
      "runner picker closed and gave focus back",
    );
    model.click();
    const popover = await view.find(
      () => view.doc.querySelector('[aria-label="모델 및 에포트 설정"]'),
      "composer popover opens",
    );
    await chooseOption(view, h, "모델 선택", "Work Opus", popover);
    await view.find(
      () =>
        view.doc
          .querySelector("[data-composer-area] .composer-model-trigger")
          ?.textContent.includes("Work Opus"),
      "model list updated for switched profile",
    );
    await view.find(
      () =>
        view.doc
          .querySelector('section[aria-label="Claude Code 구독 사용량"]')
          ?.textContent.includes("프로필: 회사 (work@example.test)"),
      "subscription limits reloaded on profile switch",
    );

    model.click();
    await view.find(() => !popover.isConnected, "model popover closed");
    trigger.click();
    const manageBtn = await view.find(
      () =>
        [...view.doc.querySelectorAll('[aria-label="실행기 및 프로필"] button')].find((b) =>
          b.textContent.includes("프로필 추가 · 로그인 관리"),
        ),
      "manage link button in popover",
    );
    manageBtn.click();
    await view.find(
      () => view.doc.querySelector("output[data-navigated-tab]")?.textContent === "agents",
      "navigates to agents settings tab",
    );
  } finally {
    view.close();
  }
});

test("the AI · Profiles settings tab supports add, in-app login with code, rename, logout, delete, and surfaces busy rejection", async () => {
  const code = await bundlePromise;
  let profiles = [
    {
      id: "prof_claude_default",
      runner: "claude",
      label: "기본",
      accountHint: "",
      orgId: null,
      isActive: true,
      connected: false,
    },
  ];
  let failActivateBusy = false;
  const submittedCodes = [];
  const renames = [];

  const view = mountDesktop(
    code,
    {
      invoke: checkedInvoke((command, args) => {
        if (command === "runner_profiles_status") {
          return {
            nodeFound: true,
            providers: {
              claude: {
                installed: true,
                activeProfileId: profiles.find((p) => p.isActive)?.id ?? "prof_claude_default",
                profiles: profiles.map((p) => ({ ...p })),
              },
              codex: { installed: true, activeProfileId: "prof_codex_default", profiles: [] },
              gemini: { installed: true, activeProfileId: "prof_gemini_default", profiles: [] },
            },
          };
        }
        if (command === "runner_profile_create") {
          const created = {
            id: "prof_claude_extra",
            runner: args.runner,
            label: args.label,
            accountHint: "",
            orgId: args.orgId,
            isActive: Boolean(args.activate),
            connected: false,
          };
          profiles.push(created);
          return { ...created };
        }
        if (command === "runner_profile_activate") {
          if (failActivateBusy) {
            throw new Error("현재 실행 중인 작업이 끝난 뒤 프로필을 변경해 주세요.");
          }
          for (const p of profiles) p.isActive = p.id === args.profileId;
          return { ...profiles.find((p) => p.id === args.profileId) };
        }
        if (command === "runner_profile_update") {
          renames.push({ ...args });
          const target = profiles.find((p) => p.id === args.profileId);
          target.label = args.label;
          target.orgId = args.orgId;
          return { ...target };
        }
        if (command === "onboarding_login_start") {
          return { id: "login-1", state: "starting" };
        }
        if (command === "onboarding_login_submit_code") {
          submittedCodes.push(args);
          const target = profiles.find((p) => p.id === "prof_claude_extra");
          if (target) {
            target.connected = true;
            target.accountHint = "extra@example.test";
          }
          return null;
        }
        if (command === "runner_profile_logout") {
          const target = profiles.find((p) => p.id === args.profileId);
          if (target) {
            target.connected = false;
            target.accountHint = "";
          }
          return null;
        }
        if (command === "runner_profile_delete") {
          profiles = profiles.filter((p) => p.id !== args.profileId);
          if (profiles.length && !profiles.some((p) => p.isActive)) profiles[0].isActive = true;
          return { ...profiles[0] };
        }
        if (command === "model_catalog") return [];
        if (command === "usage_refresh_quota") return { subscription: { rateLimitsByLimitId: {} } };
        if (command === "desktop_pet_state") return { enabled: false };
        if (command === "read_app_data") return {};
        return null;
      }),
    },
    { events: true },
  );

  try {
    const h = ui(view);
    const claudeSection = await view.find(
      () =>
        [...view.doc.querySelectorAll('[role="tabpanel"]')].find(
          (s) => s.getAttribute("aria-label") === "Claude Code",
        ),
      "Claude section in Settings",
    );

    const addBtn = [...claudeSection.querySelectorAll("button")].find((b) =>
      b.textContent.includes("+ 프로필 추가"),
    );
    addBtn.click();
    const nameInput = await view.find(
      () => claudeSection.querySelector('input[aria-label="새 프로필 이름"]'),
      "new profile name input",
    );
    h.type(nameInput, "보조");
    const submitAdd = [...claudeSection.querySelectorAll(".runner-profile-add-form button")].find(
      (b) => b.textContent.trim() === "추가",
    );
    submitAdd.click();

    const extraRow = await view.find(
      () =>
        [...claudeSection.querySelectorAll(".runner-profile-row")].find((r) =>
          r.textContent.includes("보조"),
        ),
      "new profile row rendered",
    );

    failActivateBusy = true;
    const switchBtn = [...extraRow.querySelectorAll("button")].find(
      (b) => b.textContent.trim() === "전환",
    );
    switchBtn.click();
    await view.find(
      () =>
        view.doc.body.textContent.includes("현재 실행 중인 작업이 끝난 뒤 프로필을 변경해 주세요."),
      "busy error toast rendered",
    );
    failActivateBusy = false;

    const loginBtn = [...extraRow.querySelectorAll("button")].find(
      (b) => b.textContent.trim() === "로그인",
    );
    loginBtn.click();
    await view.find(
      () => claudeSection.querySelector(".runner-profile-login"),
      "inline login progress shown",
    );
    view.emit("t2e:onboarding-login", {
      id: "login-1",
      runner: "claude",
      profileId: "prof_claude_extra",
      state: "needs_code",
      url: "https://auth.example.test/authorize",
    });
    const codeInput = await view.find(
      () => claudeSection.querySelector('input[aria-label="인증 코드"]'),
      "code input appears on needs_code",
    );
    h.type(codeInput, "code-999");
    const submitCodeBtn = [
      ...claudeSection.querySelectorAll(".runner-profile-code-form button"),
    ].find((b) => b.textContent.trim() === "확인");
    submitCodeBtn.click();
    await view.find(() => submittedCodes.length === 1, "code submitted");
    view.emit("t2e:onboarding-login", {
      id: "login-1",
      runner: "claude",
      profileId: "prof_claude_extra",
      state: "succeeded",
      accountHint: "extra@example.test",
    });
    await view.find(
      () => extraRow.textContent.includes("extra@example.test"),
      "connected account hint shown after login",
    );

    const rowButton = (name) =>
      [...extraRow.querySelectorAll("button")].find((b) => b.textContent.trim() === name);
    rowButton("편집").click();
    const labelInput = await view.find(
      () => extraRow.querySelector('input[aria-label="프로필 이름"]'),
      "profile name editor",
    );
    h.type(labelInput, "Reviewer");
    rowButton("저장").click();
    await view.find(
      () => extraRow.querySelector(".runner-profile-info strong")?.textContent === "Reviewer",
      "renamed profile shown",
    );
    assert.deepEqual(renames, [{ profileId: "prof_claude_extra", label: "Reviewer", orgId: null }]);
    assert.ok(extraRow.textContent.includes("extra@example.test"), "the rename keeps the sign-in");

    const logoutBtn = [...extraRow.querySelectorAll("button")].find(
      (b) => b.textContent.trim() === "로그아웃",
    );
    logoutBtn.click();
    await view.find(
      () => !extraRow.textContent.includes("extra@example.test"),
      "account hint cleared on logout",
    );

    const deleteBtn = [...extraRow.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === "Reviewer 삭제",
    );
    deleteBtn.click();
    await view.find(
      () => !claudeSection.textContent.includes("Reviewer"),
      "deleted profile removed from list",
    );
  } finally {
    view.close();
  }
});

test("hide mode masks hidden-org profiles and MCP / Figma panels show active profile badges and refresh on profile switch", async () => {
  const code = await bundlePromise;
  let activeClaude = "prof_claude_default";
  let mcpListQueries = 0;
  let figmaQueries = 0;

  const currentProfiles = () => ({
    nodeFound: true,
    providers: {
      claude: {
        installed: true,
        activeProfileId: activeClaude,
        profiles: [
          {
            id: "prof_claude_default",
            runner: "claude",
            label: "기본",
            accountHint: "home@example.test",
            orgId: "personal",
            isActive: activeClaude === "prof_claude_default",
            connected: true,
          },
          {
            id: "prof_claude_work",
            runner: "claude",
            label: "회사 비밀",
            accountHint: "secret@company.example",
            orgId: "company",
            isActive: activeClaude === "prof_claude_work",
            connected: true,
          },
        ],
      },
      codex: {
        installed: true,
        activeProfileId: "prof_codex_default",
        profiles: [
          {
            id: "prof_codex_default",
            runner: "codex",
            label: "코덱스 기본",
            accountHint: "codex@example.test",
            orgId: null,
            isActive: true,
            connected: true,
          },
        ],
      },
      gemini: {
        installed: true,
        activeProfileId: "prof_gemini_default",
        profiles: [],
      },
    },
  });

  const view = mountDesktop(
    code,
    {
      invoke: checkedInvoke(async (command, args) => {
        if (command === "runner_profiles_status") return currentProfiles();
        if (command === "read_profile_section" && args?.section === "organizations") {
          return {
            organizations: [
              { id: "personal", name: "Personal", color: "#487b69" },
              { id: "company", name: "Company", color: "#3d6a88" },
            ],
            current: "personal",
            accounts: [],
            defaults: [],
          };
        }
        if (command === "read_profile_section") return null;
        if (command === "workspace_query") {
          if (args?.request?.kind === "projects") {
            return [{ id: "proj-1", name: "Main Repo", org: "personal", path: "/tmp/repo" }];
          }
          return {
            projects: [{ id: "proj-1", name: "Main Repo", org: "personal", path: "/tmp/repo" }],
            sessions: [],
          };
        }
        if (command === "runner_skills" || command === "runner_commands") return [];
        if (command === "mcp_connections") {
          if (args?.operation?.kind === "presetStatus") {
            figmaQueries += 1;
            return [
              {
                name: "figma",
                status: activeClaude === "prof_claude_work" ? "connected" : "login required",
              },
            ];
          }
          if (args?.operation?.kind === "list") {
            mcpListQueries += 1;
            return [
              {
                name: activeClaude === "prof_claude_work" ? "work-mcp" : "personal-mcp",
                status: "connected",
              },
            ];
          }
          return [];
        }
        if (command === "model_catalog") {
          return [{ id: "opus", name: "Opus", description: "", efforts: [] }];
        }
        if (command === "usage_refresh_quota") {
          const group = currentProfiles().providers[args?.runner ?? "claude"];
          const active = group?.profiles?.find((p) => p.id === group.activeProfileId || p.isActive);
          return {
            subscription: {
              profileId: activeClaude,
              profileLabel: active?.label ?? "기본",
              rateLimitsByLimitId: {},
            },
          };
        }
        if (command === "desktop_pet_state") return { enabled: false };
        if (command === "read_app_data") return {};
        return null;
      }),
    },
    { events: true },
  );

  try {
    const showPanelsBtn = await view.find(
      () => view.doc.querySelector("[data-show-panels]"),
      "show-panels trigger",
    );
    showPanelsBtn.click();
    const mcpPanel = await view.find(() => view.doc.querySelector(".mcp-panel"), "MCP panel");
    await view.find(
      () => mcpPanel.textContent.includes("personal-mcp"),
      "initial MCP server loaded",
    );
    assert.ok(mcpPanel.textContent.includes("기본"), "MCP panel displays active profile badge");

    const figmaPanel = await view.find(
      () => view.doc.querySelector(".figma-connection"),
      "Figma panel",
    );
    assert.ok(figmaPanel.textContent.includes("기본"), "Figma panel displays active profile badge");
    const statusBtn = [...figmaPanel.querySelectorAll("button")].find((b) =>
      b.textContent.includes("연결 상태 확인"),
    );
    statusBtn.click();
    await view.find(
      () => figmaQueries >= 2 && figmaPanel.textContent.includes("로그인 필요"),
      "Figma status checked and settled",
    );

    const beforeMcp = mcpListQueries;
    const beforeFigma = figmaQueries;
    activeClaude = "prof_claude_work";
    view.emit("t2e:runner-profiles-changed", {
      runner: "claude",
      activeProfileId: "prof_claude_work",
    });

    await view.find(
      () => mcpListQueries > beforeMcp && mcpPanel.textContent.includes("work-mcp"),
      "MCP panel refreshes automatically on profile switch",
    );
    await view.find(
      () =>
        figmaQueries > beforeFigma &&
        figmaPanel.textContent.includes("회사 비밀") &&
        figmaPanel.textContent.includes("연결 확인"),
      "Figma panel refreshes automatically on profile switch",
    );

    view.doc.querySelector("[data-hide-company]").click();
    await view.find(
      () =>
        !view.doc
          .querySelector(".settings-section")
          ?.textContent.includes("secret@company.example"),
      "active hidden-org profile email masked in Settings",
    );
    const trigger = view.doc.querySelector("[data-composer-area] .provider-profile-trigger");
    assert.ok(
      trigger.getAttribute("aria-description") === "프로필",
      "hidden active profile label masked in composer",
    );
    assert.ok(
      !mcpPanel.textContent.includes("회사 비밀"),
      "hidden active profile masked in MCP badge",
    );
  } finally {
    view.close();
  }
});
