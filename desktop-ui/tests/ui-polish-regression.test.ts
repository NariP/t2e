import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build, computedStyles } from "../../tests/support/ui.mjs";

const src = resolve(import.meta.dirname, "../src");

test("settings rows use full-width flex layout inside grouped cards without section dividers", async (t) => {
  const style = await computedStyles(
    t,
    '<div class="settings-panel"><section class="settings-section"></section><section class="settings-section"><div class="settings-card"><div class="settings-row"><span>Label</span></div></div></section></div>',
    resolve(src, "utility-pages.css"),
  );
  assert.equal(style(".settings-row").display, "flex");
  assert.equal(style(".settings-row").justifyContent, "space-between");
  assert.equal(style(".settings-section + .settings-section").borderTopWidth, "0px");
  const selectStyle = await computedStyles(
    t,
    '<div class="settings-panel"><div class="settings-row"><button class="select-trigger">Pick</button></div></div>',
    resolve(src, "components/ui/select.css"),
  );
  assert.notEqual(selectStyle(".select-trigger").width, "100%");
});

test("model tier cells reset the dashboard borders and header background", async (t) => {
  const style = await computedStyles(
    t,
    '<table class="model-tier-table"><thead><tr><th>Title</th></tr></thead><tbody><tr><td>Item</td></tr></tbody></table>',
    resolve(src, "utility-pages.css"),
  );
  for (const selector of ["th", "td"]) {
    assert.equal(style(selector).borderTopWidth, "0px");
    assert.equal(style(selector).backgroundColor, "rgba(0, 0, 0, 0)");
  }
});

test("the profile name and organization edit action is labeled Edit in Korean", async () => {
  const profiles = await readFile(resolve(src, "components/runner-profiles-section.tsx"), "utf8");
  assert.match(profiles, /\{t\("Edit", "편집"\)\}\s*<\/Button>/u);
  assert.doesNotMatch(profiles, /이름 변경/u);
});

async function bundleButton() {
  const result = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import { act } from "react";
        import { createRoot } from "react-dom/client";
        import { ReleaseButton } from "./components/release-button";
        window.IS_REACT_ACT_ENVIRONMENT = true;
        const root = createRoot(document.getElementById("root"));
        window.ready = act(async () => root.render(<ReleaseButton />));
        window.install = () => act(async () => document.querySelector("button").click());
      `,
    },
    alias: { "@": src },
    bundle: true,
    loader: { ".css": "empty" },
    write: false,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' },
  });
  return result.outputFiles[0].text;
}

let source: Promise<string> | undefined;

async function renderButton(t: TestContext, status: string | Error) {
  source ??= bundleButton();
  const calls: [string, string?][] = [];
  const view = mountDesktop(
    await source,
    {
      async invoke(command: string, args: { version?: string }) {
        if (command === "read_profile_section") return { language: "ko" };
        calls.push([command, args?.version]);
        if (command === "release_status") {
          if (status instanceof Error) throw status;
          return status;
        }
        if (command === "release_install") {
          throw new Error("설치에 실패했어요.");
        }
        throw new Error(`Unexpected command ${command}`);
      },
    },
    { events: true },
  );
  t.after(() => view.close());
  await view.doc.defaultView.ready;
  assert.deepEqual(calls, [["release_status", undefined]]);
  return { doc: view.doc, calls };
}

test("a rejected background release check renders no alert or update button", async (t) => {
  const { doc } = await renderButton(t, new Error("offline"));
  assert.equal(doc.querySelector('[role="alert"]')?.textContent, undefined);
  assert.ok(!doc.querySelector("button"));
});

test("a rejected update install shows an alert only after clicking the button", async (t) => {
  const { doc, calls } = await renderButton(t, "0.2.0");
  assert.equal(doc.querySelector("button")?.textContent, "v0.2.0으로 업데이트");
  assert.ok(!doc.querySelector('[role="alert"]'));
  await doc.defaultView.install();
  assert.deepEqual(calls, [
    ["release_status", undefined],
    ["release_install", "0.2.0"],
  ]);
  assert.ok(doc.querySelector('[role="alert"]')?.textContent.trim());
});

test("sidebar overflow menu has no trailing separator at the bottom", async () => {
  const app = await readFile(resolve(src, "App.tsx"), "utf8");
  const menu = app.match(
    /<DropdownMenuContent[^>]*className="shell-overflow-menu"[\s\S]*?<\/DropdownMenuContent>/u,
  )?.[0];
  assert.ok(menu);
  assert.doesNotMatch(menu, /<DropdownMenuSeparator\s*\/>\s*<\/DropdownMenuContent>/u);
});

test("chat-progress preserves inline-flex over output[data-inline]", async (t) => {
  const style = await computedStyles(
    t,
    '<output class="chat-progress" data-inline>Working</output>',
    resolve(src, "components/chat-progress.css"),
  );
  assert.equal(style("output").display, "inline-flex");
  assert.equal(style("output").gap, "6px");
});

test("today content holds the chat column and reply-thinking fills it", async (t) => {
  const style = await computedStyles(
    t,
    '<div class="today-workspace"><div class="today-content"><output class="reply-thinking">Working</output></div></div>',
    resolve(src, "components/today-workspace.css"),
  );
  assert.equal(style(".today-content").maxWidth, "calc(var(--chat-width) + 80px)");
  assert.equal(style("output").maxWidth, "none");
});

test("settings cards never stack bottom and top dividers between adjacent rows", async () => {
  const linkProfiles = await readFile(resolve(src, "components/link-profiles.tsx"), "utf8");
  const chromeHead = linkProfiles.match(/<div className="([^"]*rounded-t-xl[^"]*)"[^>]*>/u)?.[1];
  assert.ok(chromeHead);
  assert.doesNotMatch(chromeHead, /\bborder-b\b/u);

  const serverSettings = await readFile(resolve(src, "components/server-settings.tsx"), "utf8");
  const serverForm = serverSettings.match(
    /<form\s+className="([^"]*)"\s+aria-label=\{t\("Connect cloud server", "클라우드 서버 연결"\)\}/u,
  )?.[1];
  assert.ok(serverForm);
  assert.doesNotMatch(serverForm, /\bdivide-y\b/u);
  assert.match(serverSettings, /border-t border-border px-4 py-3/u);

  const agentSettings = await readFile(
    resolve(src, "components/agent-provider-settings.tsx"),
    "utf8",
  );
  assert.doesNotMatch(agentSettings, /className="settings-row border-t/u);

  const addons = await readFile(resolve(src, "features/addons/AddonsManager.tsx"), "utf8");
  assert.doesNotMatch(addons, /className="settings-row border-t/u);
  assert.match(addons, /\(catalog\?\.packages\.length \?\? 0\) > 0 &&/u);

  const runnerProfiles = await readFile(
    resolve(src, "components/runner-profiles-section.tsx"),
    "utf8",
  );
  assert.match(runnerProfiles, /visibleProfiles\.length > 0 &&/u);
});
