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
  assert.ok(!content());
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
  const css = await readFile(resolve(src, "components/composer-strip.css"), "utf8");
  const panel = css.match(/\.composer-drawer\s*\{([^}]*)\}/u)?.[1];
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
  const todo = { org: "shared", projectId: "", date: "2026-12-01", kind: "todo", content: "" };
  let journal = [
    { ...todo, id: "reply", title: "답장 초안 쓰기", done: false, status: "in-progress" },
    { ...todo, id: "old", title: "끝난 일", done: true },
    { ...todo, id: "later", title: "나중 일", done: false, date: "2099-01-01" },
  ];
  let sends = 0;
  const view = mountDesktop(
    code,
    {
      async invoke(
        name: string,
        args: { key: string; id: string; value: (typeof journal)[number] },
      ) {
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
        if (name === "read_app_data") return args?.key === "journal" ? journal : null;
        if (name === "mutate_app_record") {
          journal = journal.map((entry) => (entry.id === args.id ? args.value : entry));
          return journal;
        }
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
  assert.ok(!doc.querySelector(".today-briefing-bar"));
  const field = doc.querySelector(".today-composer textarea");
  Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set?.call(
    field,
    "업무 요약",
  );
  field.dispatchEvent(new win.Event("input", { bubbles: true }));
  await view.click("요청 보내기");
  await view.find(() => doc.querySelector(".today-workspace.is-conversation"), "conversation");
  assert.ok(!doc.querySelector(".today-welcome, .today-content .briefing-cards"));
  assert.ok(doc.querySelector(".today-composer-dock > .today-briefing-bar + form.today-composer"));
  assert.ok(doc.querySelector(".composer-strip + form[data-slot=chat-composer]"));
  const trigger = await view.button("오늘 브리핑 열기");
  assert.equal(trigger.textContent, "오늘 브리핑 · 확인 2 · 진행 1 · 미결 1");
  trigger.click();
  const panel = await view.find(
    () => doc.querySelector(".today-briefing-popover"),
    "floating briefing",
  );
  assert.ok(!panel.querySelector(".briefing-cards, .open-threads-card, .today-todos"));
  const sections = () =>
    [...panel.querySelectorAll(".brief-section h3")].map((el) => el.textContent);
  await view.find(() => panel.textContent.includes("답장 초안 쓰기"), "today's to-do");
  assert.deepEqual(sections(), ["미결", "오늘 할 일"]);
  const rows = [...panel.querySelectorAll(".brief-row")].map(
    (el) =>
      `${el.querySelector(".brief-label").textContent}|${el.querySelector(".brief-title").textContent}`,
  );
  assert.deepEqual(rows, ["리마인더|미결 항목", "진행 중|답장 초안 쓰기"]);
  await view.click("답장 초안 쓰기 완료");
  await view.find(() => panel.querySelectorAll(".brief-row").length === 1, "finished to-do");
  assert.ok(doc.querySelector(".today-briefing-popover"), "stays open after finishing an item");
  const closed = () =>
    view.find(() => !doc.querySelector(".today-briefing-popover"), "closed briefing");
  panel.querySelector(".brief-summary").click();
  await closed();
  const routes: string[] = [];
  win.addEventListener("t2e:navigate", (event: CustomEvent<string>) => routes.push(event.detail));
  trigger.click();
  await view.click("미결 항목");
  await closed();
  assert.deepEqual(routes, ["routines"]);
  win.attach();
  trigger.click();
  await view.click("추가");
  await closed();
  assert.equal(sends, 1);
  assert.match(doc.querySelector(".today-composer").textContent, /note\.txt/u);
  assert.equal(reads, 2, "read once, and again after finishing an item");
});
