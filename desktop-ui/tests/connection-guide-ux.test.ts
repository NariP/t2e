import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { build } from "esbuild";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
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
          return { codex: { installed: true, subscription: subscribed } };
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

test("the guide shows all three stages in Korean and lets a subscriber continue without login", async (t) => {
  const view = await setup(t);
  await view.button("Codex");
  const guide = view.doc.querySelector(".connection-guide");
  assert.equal(guide.lang, "ko");
  assert.match(guide.textContent, /티투이 연결 가이드/);
  function stage(step: number, remaining: string, states: string[]) {
    const meta = guide.querySelector(".guide-stepper-meta").textContent;
    assert.ok(meta.includes(`${step} / 3`));
    assert.ok(meta.includes(remaining));
    const labels = [...guide.querySelectorAll("ol.guide-steps li")];
    assert.equal(labels.length, 3);
    assert.deepEqual(
      labels.map((el) => el.getAttribute("aria-current")),
      [1, 2, 3].map((n) => (n === step ? "step" : null)),
    );
    assert.deepEqual(
      [...guide.querySelectorAll(".guide-progress-segment")].map((el) => el.dataset.state),
      states,
    );
    assert.doesNotMatch(guide.textContent, /백업 가져오기|마지막 이관 결과/);
  }
  stage(1, "2단계 남음", ["current", "upcoming", "upcoming"]);
  await view.click("Codex로 바로 계속하기");
  await view.button("한국어");
  assert.equal(view.state().runner, "codex");
  assert.ok(!view.calls.some((name) => name.startsWith("onboarding_")));
  stage(2, "1단계 남음", ["done", "current", "upcoming"]);
  assert.equal(guide.querySelectorAll('.guide-languages button[data-variant="outline"]').length, 2);
  await view.click("한국어");
  await view.button("나중에 연결");
  stage(3, "마지막 단계", ["done", "done", "current"]);
  await view.click("이전");
  await view.button("English");
  await view.click("이전");
  await view.button("Codex");
  stage(1, "2단계 남음", ["current", "upcoming", "upcoming"]);
  await view.click("Codex로 바로 계속하기");
  await view.click("English");
  await view.button("Maybe later");
  assert.match(guide.textContent, /Final step/);
  await view.click("Maybe later");
  await view.find(() => view.state().guideFinished, "completion");
  assert.equal(view.state().language, "en");
  assert.ok(!view.calls.some((name) => name.startsWith("migration_")));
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
  assert.equal(reopened.doc.querySelector(".connection-guide"), null);
  await reopened.click("티투이 연결 가이드");
  await reopened.button("English");
  assert.equal(reopened.doc.querySelector(".guide-stepper"), null);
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
  await saved.button("Maybe later");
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
  for (const state of ["done", "current", "upcoming"])
    assert.ok(css.includes(`.guide-progress-segment[data-state="${state}"]`));
  assert.ok(!css.includes('.connection-guide > div > :is(div, [data-block="div"])'));
});

test("a previously paired Chrome profile allows an immediate start without pairing again", async (t) => {
  const chrome = { personal: [{ id: "Default", name: "Personal" }] };
  const view = await setup(t, { runner: "codex", language: "ko", chrome });
  await view.button("이전");
  const action = view.doc.querySelector(".guide-actions button:last-child");
  assert.equal(action.textContent, "지금 바로 시작하기");
  action.click();
  await view.find(() => view.state().guideFinished, "start with paired profile");
  assert.deepEqual(view.state().chrome, chrome);
  assert.ok(!view.calls.includes("chrome_pair_start"));
});
