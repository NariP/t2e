import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import type { GuideState } from "../src/features/onboarding/model.ts";

const src = resolve(import.meta.dirname, "../src");
const bundle = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
      import { createRoot } from "react-dom/client";
      import { ConnectionGuide, ConnectionGuideLabel } from "./components/connection-guide";
      import { RunnerProfilesSection } from "./components/runner-profiles-section";
      import { signals } from "./lib/signals";
      const root = createRoot(document.getElementById("root"));
      window.mount = (settings) => {
        if (settings) return root.render(<RunnerProfilesSection provider="codex" />);
        root.render(<ConnectionGuide>
          <button onClick={() => signals.openGuide.send()}><ConnectionGuideLabel /></button>
        </ConnectionGuide>);
      };
    `,
  },
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "empty", ".svg": "dataurl", ".png": "dataurl", ".webp": "dataurl" },
  define: { "process.env.NODE_ENV": '"production"' },
});

async function setup(
  t: TestContext,
  initial: Partial<GuideState> = {},
  subscribed = true,
  settings = false,
  waitForLogin = false,
  profiles: Record<string, unknown> | null = {},
  installed = true,
) {
  let state: GuideState = {
    runner: null,
    language: null,
    guideFinished: false,
    chrome: {},
    ...initial,
  };
  const calls: string[] = [];
  const view = mountDesktop(
    (await bundle).outputFiles[0].text,
    {
      async invoke(command: string, args: { section?: string; value: GuideState }) {
        calls.push(command);
        if (command === "read_profile_section") return args.section === "onboarding" ? state : null;
        if (command === "write_profile_section" && args.section === "onboarding") {
          state = structuredClone(args.value);
          return;
        }
        if (command === "engines_status")
          return {
            claude: { installed, subscription: false },
            codex: {
              installed,
              subscription: subscribed && installed,
              activeProfileLabel: "Personal",
              accountHint: "alex@example.test",
            },
            gemini: {
              installed,
              subscription: subscribed && installed,
              activeProfileLabel: "Studio",
            },
          };
        if (command === "runner_profiles_status" && !profiles) throw Error("Unavailable");
        if (command === "runner_profiles_status")
          return {
            providers: {
              codex: {
                installed: true,
                profiles: [
                  {
                    id: "profile",
                    label: "Primary",
                    isActive: true,
                    connected: false,
                    orgId: null,
                  },
                ],
              },
              ...profiles,
            },
          };
        if (command === "onboarding_login_start") {
          if (waitForLogin) return { state: "starting", id: "login-1" };
          return { state: "succeeded", id: null };
        }
        throw new Error(`Unexpected command ${command}`);
      },
    },
    { events: true },
  );
  t.after(() => view.close());
  Object.defineProperty(view.doc.defaultView.navigator, "language", { value: "ko-KR" });
  view.doc.defaultView.mount(settings);
  return { ...view, calls, state: () => state };
}

test("the slim stepper and footer keep navigation separate from selecting a signed-in runner", async (t) => {
  const view = await setup(t);
  const codex = await view.button("Codex");
  const guide = view.doc.querySelector(".connection-guide");
  assert.equal(guide.lang, "ko");
  assert.match(guide.textContent, /티투이 연결 가이드/);
  assert.doesNotMatch(guide.textContent, /바로 계속하기|Continue with/);
  function stage(title: string, description: string, states: string[], actions: string[]) {
    const stepper = guide.querySelector(".guide-stepper");
    assert.deepEqual(
      Array.from(stepper.children, (el: Element) => el.className),
      ["guide-progress-track", "guide-step-title", "guide-step-desc"],
    );
    assert.equal(stepper.querySelector(".guide-step-title").textContent, title);
    assert.equal(stepper.querySelector(".guide-step-desc").textContent, description);
    assert.equal(guide.textContent.split(description).length, 2);
    assert.ok(!guide.querySelector("ol.guide-steps, .guide-stepper-meta"));
    assert.doesNotMatch(
      guide.textContent,
      /[1234] *\/ *4|단계 남음|steps? left|마지막 단계|Final step|백업 가져오기|마지막 이관 결과/,
    );
    assert.deepEqual(
      [...stepper.querySelectorAll(".guide-progress-track .guide-progress-segment")].map(
        (el) => el.dataset.state,
      ),
      states,
    );
    const footer = guide.querySelector(".guide-shell > .guide-body + .guide-actions:last-child");
    assert.ok(footer);
    assert.deepEqual(
      [...footer.querySelectorAll("button")].map((el) => el.textContent),
      actions,
    );
  }
  const ai = () =>
    stage(
      "AI 연결",
      "이 Mac에서 사용할 AI 구독을 선택하세요. 로그인은 티투이 전용 프로필에만 저장돼요.",
      ["current", "upcoming", "upcoming", "upcoming"],
      ["계속하기"],
    );
  const language = (actions: string[]) =>
    stage(
      "표시 언어",
      "앱 화면과 안내 문구에서 사용할 기본 언어를 고르세요.",
      ["done", "current", "upcoming", "upcoming"],
      actions,
    );
  ai();
  assert.equal(codex.getAttribute("aria-pressed"), "true");
  await view.click("Gemini (Antigravity)");
  assert.equal(codex.getAttribute("aria-pressed"), "false");
  assert.equal((await view.button("Gemini (Antigravity)")).getAttribute("aria-pressed"), "true");
  assert.equal(view.state().runner, null);
  assert.ok(!view.calls.includes("write_profile_section"));
  ai();
  await view.click("계속하기");
  await view.button("한국어");
  assert.equal(view.state().runner, "gemini");
  assert.ok(!view.calls.some((name) => name.startsWith("onboarding_")));
  language(["이전", "계속하기"]);
  assert.equal(guide.querySelectorAll('.guide-languages button[data-variant="outline"]').length, 2);
  await view.click("한국어");
  await view.button("건너뛰기");
  stage(
    "크롬 연결 (선택)",
    "Chrome 프로필을 연결하면 AI가 해당 프로필로 웹 작업을 도울 수 있어요.",
    ["done", "done", "current", "upcoming"],
    ["이전", "건너뛰기"],
  );
  await view.click("이전");
  language(["이전", "계속하기"]);
  await view.click("계속하기");
  await view.button("건너뛰기");
  await view.click("이전");
  await view.click("이전");
  ai();
  assert.equal((await view.button("Gemini (Antigravity)")).getAttribute("aria-pressed"), "true");
  await view.click("Codex");
  await view.click("계속하기");
  await view.click("English");
  await view.button("Skip");
  stage(
    "Connect Chrome (optional)",
    "Connect a Chrome profile so your AI can help with web tasks in that profile.",
    ["done", "done", "current", "upcoming"],
    ["Back", "Skip"],
  );
  await view.click("Skip");
  await view.button("Maybe later");
  stage(
    "Git profile (optional)",
    "Sign in to GitHub or add a Git author for this organization.",
    ["done", "done", "done", "current"],
    ["Back", "Maybe later"],
  );
  assert.ok(!guide.querySelector('[data-slot="card"]'));
  await view.click("Back");
  await view.click("Skip");
  await view.click("Maybe later");
  await view.find(() => view.state().guideFinished, "completion");
  assert.equal(view.state().language, "en");
  assert.equal(view.state().runner, "codex");
  assert.ok(!view.calls.some((name) => name.startsWith("migration_")));
});

test("uninstalled CLIs are labeled separately and show install guidance instead of starting login", async (t) => {
  const view = await setup(
    t,
    {},
    false,
    false,
    false,
    {
      codex: { installed: false, profiles: [] },
      claude: { installed: false, profiles: [] },
      gemini: { installed: false, profiles: [] },
    },
    false,
  );
  const codex = await view.button("Codex");
  assert.equal(codex.querySelector(".guide-provider-status")?.textContent, "설치 필요");
  const guide = view.doc.querySelector(".connection-guide");
  assert.match(guide.textContent, /이 Mac에 설치된 AI CLI가 없어요/);
  const commands = [...guide.querySelectorAll("code")].map((node) => node.textContent);
  assert.deepEqual(commands, [
    "npm install -g @anthropic-ai/claude-code",
    "npm install -g @openai/codex",
    "curl -fsSL https://antigravity.google/cli/install.sh | bash",
  ]);
  assert.deepEqual(
    [...guide.querySelectorAll("li a")].map((node) => node.getAttribute("href")),
    [
      "https://docs.anthropic.com/en/docs/claude-code/overview",
      "https://github.com/openai/codex",
      "https://antigravity.google/docs/getting-started?tab=cli",
    ],
  );
  assert.match(guide.textContent, /Gemini \(Antigravity\) CLI \(agy\)/);
  await view.click("Codex");
  assert.ok(!view.calls.includes("onboarding_login_start"));
  assert.match(guide.textContent, /Codex CLI/);
  await view.button("다시 확인");
});

test("single profile pills use the engine hint or label when profile lookup is unavailable", async (t) => {
  const view = await setup(t, {}, true, false, false, null);
  const codex = await view.button("Codex");
  const pill = codex.querySelector(".guide-avatar-pill");
  assert.ok(pill);
  assert.equal(pill.title, "alex@example.test");
  assert.equal(pill.querySelector(".guide-avatar-hint").textContent, "alex@example.test");
  assert.equal(
    pill.querySelector('[data-slot="avatar"] [data-slot="avatar-fallback"]').textContent,
    "AL",
  );
  assert.equal(pill.querySelector('[data-slot="avatar-badge"] .sr-only').textContent, "로그인됨");
  assert.ok(!codex.querySelector('[data-slot="badge"]'));
  assert.equal(codex.textContent.split("로그인됨").length, 2);
  const gemini = await view.button("Gemini (Antigravity)");
  assert.equal(gemini.querySelector(".guide-avatar-hint").textContent, "Studio");
  assert.equal(
    (await view.button("Claude Code")).querySelector(".guide-provider-status").textContent,
    "로그인 필요",
  );
  assert.equal(view.calls.filter((name) => name === "runner_profiles_status").length, 1);
});

test("only connected profiles count in a group even without an active subscription flag", async (t) => {
  const view = await setup(t, {}, false, false, false, {
    codex: {
      profiles: [
        { id: "a", connected: true, accountHint: "sam@example.test", label: "One" },
        { id: "b", connected: false, label: "Disconnected" },
        { id: "c", connected: true, label: "팀 계정" },
      ],
    },
  });
  const codex = await view.button("Codex");
  const group = codex.querySelector('[data-slot="avatar-group"]');
  assert.ok(group);
  assert.equal(group.querySelectorAll('[data-slot="avatar"]').length, 2);
  assert.equal(group.querySelectorAll('[data-slot="avatar-badge"]').length, 2);
  assert.match(codex.textContent, /2개 프로필/u);
  const title = codex.querySelector(".guide-avatar-pill").title;
  assert.match(title, /sam@example.test/u);
  assert.match(title, /팀 계정/u);
  assert.doesNotMatch(title, /Disconnected/u);
  await view.click("Codex");
  assert.equal(view.state().runner, null);
  await view.click("계속하기");
  await view.button("한국어");
  assert.equal(view.state().runner, "codex");
  assert.ok(!view.calls.includes("onboarding_login_start"));
});

test("returning to AI prefers the saved runner and shows its connected profiles in English", async (t) => {
  const view = await setup(t, { runner: "gemini", language: "en" }, true, false, false, {
    gemini: {
      profiles: [
        { id: "work", connected: true, accountHint: "work@example.test", label: "Work" },
        { id: "home", connected: true, label: "Home" },
      ],
    },
  });
  await view.click("Back");
  await view.click("Back");
  const saved = await view.button("Gemini (Antigravity)");
  assert.equal(saved.getAttribute("aria-pressed"), "true");
  assert.equal((await view.button("Codex")).getAttribute("aria-pressed"), "false");
  assert.equal(saved.querySelector(".guide-avatar-hint").textContent, "2 profiles");
  assert.equal(saved.querySelector(".guide-avatar-pill").title, "work@example.test, Home");
  assert.equal(saved.textContent.split("Signed in").length, 2);
  assert.equal(view.calls.includes("write_profile_section"), false);
});

test("continue is disabled until a provider connects and a new login advances automatically", async (t) => {
  const view = await setup(t, {}, false);
  await view.button("Codex");
  const next = view.doc.querySelector(".guide-actions button");
  assert.ok(next?.disabled);
  await view.click("Codex");
  await view.button("한국어");
  assert.equal(view.state().runner, "codex");
  assert.equal(view.calls.filter((name) => name === "onboarding_login_start").length, 1);
});

test("closing with a subscription saves the detected language and keeps the guide manual on restart", async (t) => {
  const view = await setup(t);
  await view.button("Codex");
  view.doc.querySelector('[data-slot="dialog-close"]').click();
  await view.find(() => !view.doc.querySelector(".connection-guide"), "closed");
  assert.deepEqual(view.state(), {
    runner: "codex",
    language: "ko",
    guideFinished: true,
    chrome: {},
  });
  const reopened = await setup(t, view.state());
  await reopened.button("티투이 연결 가이드");
  assert.ok(!reopened.doc.querySelector(".connection-guide"));
  await reopened.click("티투이 연결 가이드");
  await reopened.button("English");
  assert.ok(!reopened.doc.querySelector(".guide-stepper"));
  assert.doesNotMatch(
    reopened.doc.querySelector(".connection-guide").textContent,
    /백업 가져오기|마지막 이관 결과|Codex/,
  );
  await reopened.click("English");
  await reopened.find(() => reopened.state().language === "en", "language switch");
});

test("closing without an AI keeps setup pending and a saved runner keeps its selected language", async (t) => {
  const empty = await setup(t, {}, false);
  await empty.button("Codex");
  empty.doc.querySelector('[data-slot="dialog-close"]').click();
  await empty.find(() => !empty.doc.querySelector(".connection-guide"), "closed");
  assert.equal(empty.state().guideFinished, false);
  const saved = await setup(t, { runner: "claude", language: "en" }, false);
  await saved.button("Skip");
  await saved.click("Close");
  await saved.find(() => !saved.doc.querySelector(".connection-guide"), "closed");
  assert.equal(saved.state().guideFinished, true);
  assert.equal(saved.state().language, "en");
});

test("settings sign-in fills only an empty guide runner", async (t) => {
  const first = await setup(t, {}, false, true);
  await first.click("로그인");
  await first.button("로그인");
  assert.equal(first.state().runner, "codex");
  const existing = await setup(t, { runner: "claude" }, false, true);
  await existing.click("로그인");
  await existing.button("로그인");
  assert.equal(existing.state().runner, "claude");
  const pending = await setup(t, {}, false, true, true);
  await pending.click("로그인");
  await pending.button("취소");
  assert.equal(pending.state().runner, null);
  pending.emit("t2e:onboarding-login", { runner: "codex", id: "login-1", state: "succeeded" });
  await pending.find(() => pending.state().runner === "codex", "guide updated after browser login");
});

test("language cards, actions and progress have scoped layout rules", async () => {
  const css = await readFile(resolve(src, "components/connection-guide.css"), "utf8");
  assert.match(
    css,
    /\.guide-languages\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/u,
  );
  assert.match(
    css,
    /\.guide-actions\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*space-between;/u,
  );
  for (const state of ["done", "current", "upcoming", "upcoming"])
    assert.ok(css.includes(`.guide-progress-segment[data-state="${state}"]`));
  assert.match(
    css,
    /\[data-slot="dialog-content"\]\.connection-guide:has\(\.guide-stepper\)\s*\{[^}]*width: min\(34rem, calc\(100% - 2rem\)\);[^}]*height: min\(27\.5rem, 85dvh\);[^}]*display: flex;[^}]*flex-direction: column;/u,
  );
  assert.match(css, /\.guide-progress-track\s*\{[^}]*repeat\(4, minmax\(0, 1fr\)\)/u);
  assert.match(css, /\.guide-body\s*\{[^}]*flex: 1;[^}]*min-height: 0;[^}]*overflow-y: auto;/u);
  assert.match(css, /\.guide-actions\s*\{[^}]*margin-top: auto;[^}]*flex-shrink: 0;/u);
  assert.ok(!css.includes('.connection-guide > div > :is(div, [data-block="div"])'));
});

test("a previously paired Chrome profile continues to Git without pairing again", async (t) => {
  const chrome = { personal: [{ id: "Default", name: "Personal" }] };
  const view = await setup(t, { runner: "codex", language: "ko", chrome });
  await view.button("이전");
  await view.button("연결 해제");
  const row = [...view.doc.querySelectorAll(".guide-body li")].find((item) =>
    item.textContent?.includes("Personal"),
  );
  assert.ok(row?.textContent.includes("Personal"));
  assert.ok(!view.doc.querySelector('.connection-guide [data-slot="card"]'));
  const action = view.doc.querySelector(".guide-actions button:last-child");
  assert.equal(action.textContent, "계속하기");
  action.click();
  await view.button("GitHub로 로그인 (gh)");
  assert.equal(view.state().guideFinished, false);
  assert.equal(view.doc.querySelector(".guide-step-title").textContent, "Git 프로필 (선택)");
  await view.click("나중에 연결");
  await view.find(() => view.state().guideFinished, "start with paired profile");
  assert.deepEqual(view.state().chrome, chrome);
  assert.ok(!view.calls.includes("chrome_pair_start"));
});
