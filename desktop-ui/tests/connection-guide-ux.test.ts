import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { JSDOM } from "jsdom";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { uiClock } from "../../tests/support/ui-clock.mjs";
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
  chrome: { status?: () => string; seconds?: number; unreadable?: boolean; packs?: boolean } = {},
) {
  let state: GuideState = {
    runner: null,
    language: null,
    guideFinished: false,
    chrome: {},
    ...initial,
  };
  const calls: string[] = [];
  const requests: { command: string; args: Record<string, unknown> }[] = [];
  const view = mountDesktop(
    (await bundle).outputFiles[0].text,
    {
      async invoke(
        command: string,
        args: { section?: string; value: GuideState } & Record<string, unknown>,
      ) {
        calls.push(command);
        requests.push({ command, args });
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
        if (command === "onboarding_login_submit_code" || command === "onboarding_login_cancel")
          return null;
        if (command === "language_pack_status" && chrome.packs)
          return { total: 4290, packs: [], job: null, connected: true, active: "", error: null };
        if (command === "onboarding_candidates") {
          if (chrome.unreadable) throw Error("Operation not permitted (os error 1)");
          return [
            { id: "Default", name: "Personal" },
            { id: "Profile 1", name: "Work" },
          ];
        }
        if (command === "chrome_pair_start")
          return {
            code: "K7Q2-M9XD",
            expiresInSeconds: chrome.seconds ?? 120,
            packagePath: "/fixture/t2e-chrome-extension.zip",
          };
        if (command === "chrome_pair_status") return chrome.status?.() ?? "waiting";
        if (command === "chrome_pair_revoke") return null;
        throw new Error(`Unexpected command ${command}`);
      },
    },
    { events: true },
  );
  t.after(() => view.close());
  Object.defineProperty(view.doc.defaultView.navigator, "language", { value: "ko-KR" });
  view.doc.defaultView.mount(settings);
  return { ...view, calls, requests, state: () => state };
}

test("the slim stepper and footer keep navigation separate from selecting a signed-in runner", async (t) => {
  const view = await setup(t);
  const codex = await view.button("Codex");
  const guide = view.doc.querySelector(".connection-guide");
  assert.equal(guide.lang, "ko");
  assert.match(guide.textContent, /티투이 연결 가이드/);
  function stage(title: string, description: string, states: string[], actions: string[]) {
    const stepper = guide.querySelector(".guide-stepper");
    assert.deepEqual(
      Array.from(stepper.children, (el: Element) => el.className),
      ["guide-progress-track", "guide-step-title", "guide-step-desc"],
    );
    assert.equal(stepper.querySelector(".guide-step-title").textContent, title);
    assert.equal(stepper.querySelector(".guide-step-desc").textContent, description);
    assert.equal(guide.textContent.split(description).length, 2);
    assert.doesNotMatch(guide.textContent, /[1234] *\/ *4/);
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

test("a connected card shows the profile name over the account email, or the name alone when no email is known", async (t) => {
  const view = await setup(t, {}, true, false, false, null);
  const codex = await view.button("Codex");
  const account = codex.querySelector(".guide-provider-account");
  assert.ok(account);
  assert.equal(account.title, "alex@example.test");
  assert.deepEqual(
    Array.from(account.children, (line: Element) => line.textContent),
    ["로그인됨Personal", "alex@example.test"],
  );
  assert.equal(account.querySelector(".guide-provider-email").textContent, "alex@example.test");
  assert.ok(!codex.querySelector('[data-slot="avatar"], [data-slot="badge"]'));
  assert.equal(codex.textContent.split("로그인됨").length, 2);
  const gemini = await view.button("Gemini (Antigravity)");
  assert.equal(gemini.querySelector(".guide-provider-account").textContent, "로그인됨Studio");
  assert.ok(!gemini.querySelector(".guide-provider-email"));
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
  const account = codex.querySelector(".guide-provider-account");
  assert.equal(account.textContent, "로그인됨2개 프로필");
  assert.ok(!codex.querySelector('[data-slot="avatar"], .guide-provider-email'));
  assert.match(account.title, /sam@example.test/u);
  assert.match(account.title, /팀 계정/u);
  assert.doesNotMatch(account.title, /Disconnected/u);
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
  const account = saved.querySelector(".guide-provider-account");
  assert.equal(account.textContent, "Signed in2 profiles");
  assert.equal(account.title, "work@example.test, Home");
  assert.equal(saved.textContent.split("Signed in").length, 2);
  assert.equal(view.calls.includes("write_profile_section"), false);
});

test("a waiting sign-in is shown on its card with one line below, and a code sign-in shows one field that Continue sends", async (t) => {
  const view = await setup(t, {}, false, false, true);
  await view.click("Codex");
  const guide = view.doc.querySelector(".connection-guide");
  await view.find(() => guide.textContent.includes("로그인 중"), "signing in");
  const card = (name: string) =>
    [...guide.querySelectorAll(".guide-providers button")].find(
      (node) => node.getAttribute("aria-label") === name,
    ) as HTMLButtonElement;
  assert.equal(card("Codex").querySelector(".guide-provider-status").textContent, "로그인 중");
  assert.equal(card("Codex").getAttribute("aria-pressed"), "true");
  assert.ok(card("Codex").disabled && card("Claude Code").disabled);
  assert.match(guide.textContent, /브라우저에서 로그인을 마치면 다음 단계로 넘어가요\./u);
  const names = () =>
    [...guide.querySelectorAll(".guide-body button")].map((node) => node.textContent.trim());
  assert.ok(names().includes("취소") && !names().includes("링크 다시 열기"));
  const next = guide.querySelector(".guide-actions button") as HTMLButtonElement;
  assert.ok(next.disabled);
  const event = (state: string) =>
    view.emit("t2e:onboarding-login", {
      id: "login-1",
      runner: "codex",
      state,
      url: "https://example.test/sign-in",
    });
  event("waiting_browser");
  await view.find(() => names().includes("링크 다시 열기"), "link to open again");
  event("needs_code");
  const field = (await view.find(
    () => guide.querySelector('input[placeholder="브라우저에 표시된 인증 코드"]'),
    "code field",
  )) as HTMLInputElement;
  assert.equal(field.getAttribute("aria-label"), "인증 코드");
  assert.doesNotMatch(guide.textContent, /브라우저에서 로그인을 마치면/u);
  assert.deepEqual(
    names().filter((name) => ["확인", "링크 다시 열기", "취소"].includes(name)),
    ["취소"],
  );
  assert.ok(next.disabled);
  const write = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set;
  write.call(field, " code-123 ");
  field.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  await view.find(() => !next.disabled, "continue with a code");
  next.click();
  await view.find(() => view.calls.includes("onboarding_login_submit_code"), "code sent");
  assert.equal(
    JSON.stringify(
      view.requests.find(({ command }) => command === "onboarding_login_submit_code").args,
    ),
    JSON.stringify({ id: "login-1", code: "code-123" }),
  );
  await view.click("취소");
  await view.find(() => view.calls.includes("onboarding_login_cancel"), "cancelled");
  await view.find(() => !guide.textContent.includes("로그인 중"), "cards return");
});

test("the language step names the connected AI in the language pack line", async (t) => {
  const view = await setup(t, { runner: "codex" }, true, false, false, {}, true, { packs: true });
  await view.button("한국어");
  const guide = view.doc.querySelector(".connection-guide");
  await view.find(() => guide.textContent.includes("4,290"), "language pack line");
  assert.match(
    guide.textContent,
    /다른 언어가 필요하세요\? 연결한 Codex로 문장 4,290개를 번역해요\. 몇 분 걸려요\./u,
  );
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
  assert.doesNotMatch(reopened.doc.querySelector(".connection-guide").textContent, /Codex/);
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

test("language cards, actions and progress have scoped layout rules", async (t) => {
  const css = await readFile(resolve(src, "components/connection-guide.css"), "utf8");
  const { window } = new JSDOM(`<style>${css}</style>
    <div data-slot="dialog-content" class="connection-guide">
      <div class="guide-shell">
        <div class="guide-stepper">
          <div class="guide-progress-track">
            <i class="guide-progress-segment" data-state="done"></i>
            <i class="guide-progress-segment" data-state="current"></i>
            <i class="guide-progress-segment" data-state="upcoming"></i>
          </div>
        </div>
        <div class="guide-body">
          <p id="note">Note</p>
          <div class="error-line"><p id="error">Failed</p></div>
          <div class="guide-languages"></div>
          <div class="guide-providers"><button data-slot="button"></button></div>
        </div>
        <div class="guide-actions"></div>
      </div>
    </div>`);
  t.after(() => window.close());
  const style = (selector: string, ...keys: string[]) => {
    const found = window.document.querySelector(selector);
    assert.ok(found, selector);
    const computed = window.getComputedStyle(found);
    return keys.map((key) => computed.getPropertyValue(key));
  };
  assert.deepEqual(style(".guide-languages", "display", "grid-template-columns"), [
    "grid",
    "repeat(2, minmax(0, 1fr))",
  ]);
  assert.deepEqual(
    style(".guide-actions", "display", "justify-content", "margin-top", "flex-shrink"),
    ["flex", "space-between", "auto", "0"],
  );
  assert.deepEqual(
    ["done", "current", "upcoming"].map((state) =>
      style(`.guide-progress-segment[data-state="${state}"]`, "background", "opacity"),
    ),
    [
      ["var(--primary)", "0.55"],
      ["var(--primary)", "1"],
      ["var(--border)", "1"],
    ],
  );
  assert.deepEqual(style(".connection-guide", "width", "height", "display", "flex-direction"), [
    "min(544px, 100% - 32px)",
    "min(440px, 85dvh)",
    "flex",
    "column",
  ]);
  assert.deepEqual(style(".guide-progress-track", "grid-template-columns"), [
    "repeat(4, minmax(0, 1fr))",
  ]);
  assert.deepEqual(style(".guide-body", "flex-grow", "min-height", "overflow-y"), [
    "1",
    "0px",
    "auto",
  ]);
  assert.deepEqual(style('.guide-providers [data-slot="button"]', "min-height"), ["112px"]);
  assert.deepEqual(style("#note", "color"), ["var(--muted-foreground)"]);
  assert.deepEqual(style("#error", "color"), ["var(--status-error)"]);
  const dividers = Array.from(window.document.styleSheets[0].cssRules)
    .filter((rule) => /border-(?:top|bottom)/u.test(rule.cssText))
    .map((rule) => rule.cssText);
  assert.deepEqual(dividers, []);
});

test("a previously paired Chrome profile continues to Git without pairing again", async (t) => {
  const chrome = { personal: [{ id: "Default", name: "Personal" }] };
  const view = await setup(t, { runner: "codex", language: "ko", chrome });
  await view.button("이전");
  await view.button("연결 해제");
  const tile = view.doc.querySelector('.guide-body li [data-state="paired"]');
  assert.ok(tile?.textContent.includes("Personal"));
  assert.ok(tile.querySelector('[role="img"][aria-label="연결됨"]'));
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

async function chromeStep(t: TestContext, chrome: Parameters<typeof setup>[7]) {
  const view = await setup(
    t,
    { runner: "codex", language: "ko" },
    true,
    false,
    false,
    {},
    true,
    chrome,
  );
  const clock = uiClock({ minimum: 1000, intervals: true, dates: true });
  clock.attach(view.doc.defaultView);
  const start = await view.button("Chrome 프로필 연결");
  const guide = view.doc.querySelector(".connection-guide");
  const tile = (name: string) =>
    [...guide.querySelectorAll(".guide-body li > *")].find((node) =>
      node.textContent.includes(name),
    ) as HTMLElement;
  return { view, clock, guide, start, tile };
}

test("Chrome profiles are cards in two columns; choosing one shows the code with copy and a countdown above them and connects by itself", async (t) => {
  let status = "waiting";
  const { view, clock, guide, start, tile } = await chromeStep(t, { status: () => status });
  const empty = start.parentElement;
  assert.match(empty.className, /bg-secondary/u);
  assert.match(empty.className, /items-center/u);
  assert.doesNotMatch(empty.className, /border/u);
  assert.equal(empty.textContent, "연결된 Chrome 프로필이 없어요.Chrome 프로필 연결");
  start.click();
  await view.find(() => tile("Work"), "profile cards");
  const list = guide.querySelector(".guide-body ul");
  assert.match(list.className, /grid-cols-2/u);
  assert.deepEqual(
    Array.from(list.querySelectorAll("li"), (row: Element) => row.textContent),
    ["Personal", "Work"],
  );
  assert.doesNotMatch(guide.textContent, /취소/u);
  tile("Work").click();
  const code = await view.find(
    () => [...guide.querySelectorAll("output")].find((node) => node.textContent === "K7Q2-M9XD"),
    "pairing code",
  );
  const body = guide.querySelector(".guide-body");
  assert.ok(
    code.compareDocumentPosition(list) & view.doc.defaultView.Node.DOCUMENT_POSITION_FOLLOWING,
    "the code sits above the cards",
  );
  assert.ok(body.querySelector('button[aria-label="코드 복사"]'));
  const timer = body.querySelector('[role="timer"]');
  assert.equal(timer.textContent, "2:00");
  assert.equal(tile("Work").getAttribute("aria-pressed"), "true");
  assert.ok(tile("Work").querySelector('[role="img"][aria-label="연결 중"]'));
  assert.ok((tile("Personal") as HTMLButtonElement).disabled);
  assert.match(body.textContent, /Work의 티투이 확장에 이 코드를 넣으세요\./u);
  assert.ok(!body.querySelector("[data-install-guide]"));
  await view.click("확장 설치 방법");
  assert.match(
    (await view.find(() => body.querySelector("[data-install-guide]"), "install guide"))
      .textContent,
    /경로가 \.zip 파일이면 앱 밖으로 복사한 뒤 압축을 푸세요\./u,
  );
  await clock.advance(3000);
  await view.find(() => timer.textContent === "1:57", "countdown");
  assert.equal(view.calls.filter((name) => name === "chrome_pair_status").length, 2);
  assert.deepEqual(view.state().chrome, {});
  status = "paired";
  await clock.advance(1500);
  await view.find(() => tile("Work").querySelector('[aria-label="연결됨"]'), "connected mark");
  assert.equal(
    JSON.stringify(view.state().chrome),
    '{"personal":[{"id":"Profile 1","name":"Work"}]}',
  );
  assert.ok(!guide.querySelector("output") && !guide.querySelector('[role="timer"]'));
  assert.equal(guide.querySelector(".guide-actions button:last-child").textContent, "계속하기");
  assert.ok(!(tile("Personal") as HTMLButtonElement).disabled);
  const checks = view.calls.filter((name) => name === "chrome_pair_status").length;
  await clock.advance(6000);
  assert.equal(view.calls.filter((name) => name === "chrome_pair_status").length, checks);
});

test("a code that runs out of time marks its card as not connected and says to choose it again", async (t) => {
  const { view, clock, guide, start, tile } = await chromeStep(t, { seconds: 3 });
  start.click();
  (await view.find(() => tile("Work"), "profile cards")).click();
  await view.find(() => guide.querySelector('[role="timer"]')?.textContent === "0:03", "countdown");
  await clock.advance(4000);
  await view.find(() => tile("Work").querySelector('[aria-label="연결 안 됨"]'), "failed mark");
  assert.equal(
    guide.querySelector('.guide-body [role="alert"]').textContent,
    "코드 시간이 지났어요. Work 카드를 다시 눌러 주세요.",
  );
  assert.ok(!guide.querySelector("output") && !guide.querySelector('[role="timer"]'));
  assert.equal(guide.querySelector(".guide-actions button:last-child").textContent, "건너뛰기");
  tile("Work").click();
  await view.find(() => guide.querySelector("output"), "a new code");
  assert.ok(!guide.querySelector('.guide-body [role="alert"]'));
});

test("when the Chrome profiles cannot be read the reason appears under the button in the same box", async (t) => {
  const { view, start } = await chromeStep(t, { unreadable: true });
  start.click();
  const alert = await view.find(
    () => start.parentElement.querySelector('.error-line [role="alert"]'),
    "error under the button",
  );
  assert.equal(
    alert.textContent,
    "Chrome 프로필 목록을 읽지 못했어요. 파일 접근 권한을 확인해 주세요.",
  );
  assert.equal(
    start.parentElement.querySelector(".error-detail pre").textContent,
    "Operation not permitted (os error 1)",
  );
  assert.ok(!start.parentElement.querySelector(".error-detail").open);
});
