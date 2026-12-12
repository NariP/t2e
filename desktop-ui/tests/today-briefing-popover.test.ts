import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { build } from "esbuild";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";

const src = resolve(import.meta.dirname, "../src");

async function bundle(contents: string) {
  const result = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        const root = createRoot(document.getElementById("root"));
        window.unmount = () => root.unmount();
        ${contents}
      `,
    },
    plugins: [
      {
        name: "briefing-host",
        setup(builder) {
          builder.onLoad({ filter: /\/host-commands\.ts$/ }, () => ({
            contents:
              "export const hostCommand = (name, args) => window.__TAURI_INTERNALS__.invoke(name, args);",
          }));
        },
      },
    ],
    alias: { "@": src },
    bundle: true,
    write: false,
    jsx: "automatic",
    logLevel: "silent",
    loader: { ".css": "empty", ".webp": "dataurl", ".png": "dataurl", ".svg": "dataurl" },
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.MODE": '"test"',
      "import.meta.env.DEV": "false",
    },
  });
  return result.outputFiles[0].text;
}

let source: Promise<string> | undefined;
async function popover(t: TestContext) {
  source ??= bundle(`
    import { briefingTriggerLabel, TodayBriefingPopover } from "./components/today-briefing-popover";
    window.label = briefingTriggerLabel;
    flushSync(() => root.render(
      <TodayBriefingPopover waiting={1} running={0} openCount={3}>
        {close => <button onClick={close}>프로젝트 열기</button>}
      </TodayBriefingPopover>
    ));
  `);
  const view = mountDesktop(await source, {});
  t.after(() => {
    view.doc.defaultView.unmount();
    view.close();
  });
  return view;
}

test("the briefing label includes only positive counts in waiting, running, open order", async (t) => {
  const { doc } = await popover(t);
  const label = doc.defaultView.label;
  assert.equal(label({ waiting: 0, running: 0, openCount: 0 }), "오늘 브리핑");
  assert.equal(label({ waiting: 0, running: 2, openCount: 0 }), "오늘 브리핑 · 진행 2");
  assert.equal(
    label({ waiting: 1, running: 2, openCount: 3 }),
    "오늘 브리핑 · 확인 1 · 진행 2 · 미결 3",
  );
});

test("the briefing opens above the trigger and closes on an action, Escape or an outside click", async (t) => {
  const view = await popover(t);
  const { doc } = view;
  const win = doc.defaultView;
  const trigger = await view.button("오늘 브리핑 열기");
  assert.equal(trigger.textContent, "오늘 브리핑 · 확인 1 · 미결 3");
  const content = () => doc.querySelector(".today-briefing-popover");
  const open = async () => {
    trigger.click();
    await view.find(content, "briefing content");
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
  };
  const closed = () =>
    view.find(
      () => !content() && trigger.getAttribute("aria-expanded") === "false",
      "closed briefing",
    );
  assert.equal(content(), null);
  await open();
  await view.click("프로젝트 열기");
  await closed();
  await open();
  doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await closed();
  await open();
  await new Promise((resolve) => win.requestAnimationFrame(resolve));
  doc.body.dispatchEvent(
    new win.PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }),
  );
  doc.body.dispatchEvent(
    new win.PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }),
  );
  doc.body.click();
  await closed();
});

test("briefing details scroll within a height-limited popover surface", async () => {
  const css = await readFile(resolve(src, "components/today-briefing-popover.css"), "utf8");
  const panel = css.match(/\.today-briefing-popover\s*\{([^}]*)\}/u)?.[1];
  assert.ok(panel);
  assert.match(panel, /background:\s*var\(--popover\)/u);
  assert.match(panel, /max-height:\s*min\(60vh,\s*520px\)/u);
  assert.match(panel, /overflow-y:\s*auto/u);
});

test("Today shares one overview and moves the inline briefing above the composer when chat starts", async (t) => {
  const code = await bundle(`
    import { TodayWorkspace } from "./components/today-workspace";
    import { setAttachmentDraft } from "./components/composer-attachments";
    window.attach = () => flushSync(() => setAttachmentDraft("today:all", [
      { id: "note", name: "note.txt", size: 1, dataUrl: "data:text/plain;base64,QQ==" }
    ]));
    window.projects = [];
    flushSync(() => root.render(<TodayWorkspace org="all" onProject={seed => window.projects.push(seed)} />));
  `);
  let reads = 0;
  let sends = 0;
  const view = mountDesktop(
    code,
    {
      async invoke(name: string) {
        if (name === "today_overview") {
          reads++;
          return {
            projects: 1,
            waiting: 2,
            running: 1,
            cards: [],
            openThreads: [
              {
                id: "task",
                title: "미결 항목",
                sourceKind: "routine",
                routineId: "reminder",
                org: "personal",
                sourceRef: "todo",
              },
            ],
          };
        }
        if (name === "workspace_sync")
          return {
            epoch: "test",
            revision: 1,
            reset: false,
            sessions: [],
            projects: [],
            details: [],
          };
        if (name === "inbox_state") return { items: [], sources: [] };
        if (name === "read_profile_section") return null;
        if (name === "start_assistant") {
          sends++;
          return "assistant";
        }
        return [];
      },
    },
    { events: true },
  );
  const { doc } = view;
  const win = doc.defaultView;
  t.after(() => {
    win.unmount();
    view.close();
  });
  await view.find(
    () => doc.querySelector(".today-content .open-threads-card")?.textContent.includes("미결 항목"),
    "inline briefing",
  );
  assert.ok(doc.querySelector(".today-welcome"));
  assert.equal(doc.querySelector(".today-briefing-bar"), null);
  const field = doc.querySelector(".today-composer textarea");
  Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set?.call(
    field,
    "업무 요약",
  );
  field.dispatchEvent(new win.Event("input", { bubbles: true }));
  await view.click("요청 보내기");
  await view.find(() => doc.querySelector(".today-workspace.is-conversation"), "conversation");
  assert.equal(doc.querySelector(".today-welcome, .today-content .briefing-cards"), null);
  assert.ok(doc.querySelector(".today-composer-dock > .today-briefing-bar + form.today-composer"));
  const trigger = await view.button("오늘 브리핑 열기");
  assert.equal(trigger.textContent, "오늘 브리핑 · 확인 2 · 진행 1 · 미결 1");
  trigger.click();
  const panel = await view.find(
    () => doc.querySelector(".today-briefing-popover"),
    "floating briefing",
  );
  for (const selector of [
    ".briefing-cards",
    ".open-threads-card",
    ".today-todos",
    ".today-status",
  ]) {
    assert.ok(panel.querySelector(selector), selector);
  }
  const closed = () =>
    view.find(() => !doc.querySelector(".today-briefing-popover"), "closed briefing");
  panel.querySelector(".today-status").click();
  await closed();
  const routes: string[] = [];
  win.addEventListener("t2e:navigate", (event: CustomEvent<string>) => routes.push(event.detail));
  trigger.click();
  await view.click("루틴 열기");
  await closed();
  assert.deepEqual(routes, ["routines"]);
  win.attach();
  trigger.click();
  await view.click("프로젝트 열기");
  await closed();
  assert.equal(sends, 1);
  assert.equal(win.projects.length, 1);
  assert.match(doc.querySelector(".today-composer").textContent, /note\.txt/u);
  assert.equal(reads, 1);
});
