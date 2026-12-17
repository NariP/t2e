import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

const src = resolve(import.meta.dirname, "../src");

test("model tier cells reset the dashboard borders and header background", async () => {
  const css = await readFile(resolve(src, "utility-pages.css"), "utf8");
  const cells = css.match(/\.model-tier-table\s+:is\(th,\s*td\)\s*\{([^}]*)\}/u)?.[1];
  assert.ok(cells);
  assert.match(cells, /\bborder:\s*0\s*;/u);
  assert.match(cells, /\bbackground:\s*transparent\s*;/u);
});

test("the profile name and organization edit action is labeled 편집", async () => {
  const profiles = await readFile(resolve(src, "components/runner-profiles-section.tsx"), "utf8");
  assert.match(profiles, />\s*편집\s*<\/Button>/u);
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

test("chat-progress preserves inline-flex over output[data-inline]", async () => {
  const css = await readFile(resolve(src, "components/chat-progress.css"), "utf8");
  const rule = css.match(
    /(?:output\.chat-progress\[data-inline\]|\.chat-progress\[data-inline\])[^\{]*\{([^}]*)\}/u,
  )?.[1];
  assert.ok(rule);
  assert.match(rule, /\bdisplay:\s*inline-flex;/u);
  assert.match(rule, /\bgap:\s*6px;/u);
});

test("today workspace aligns reply-thinking to the 780px transcript column", async () => {
  const css = await readFile(resolve(src, "components/today-workspace.css"), "utf8");
  const rule = css.match(/\.today-workspace\s+\.reply-thinking\s*\{([^}]*)\}/u)?.[1];
  assert.ok(rule);
  assert.match(rule, /\bmax-width:\s*780px;/u);
  assert.match(rule, /\bmargin-inline:\s*auto;/u);
});
