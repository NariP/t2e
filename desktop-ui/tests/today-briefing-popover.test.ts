import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

const src = resolve(import.meta.dirname, "../src");
const NOW = new Date(2026, 5, 15, 12).getTime();
const TODAY = "2026-06-15";

function freezeClock(w: typeof globalThis) {
  const RealDate = w.Date;
  w.Date = class extends RealDate {
    constructor(...args: unknown[]) {
      super(...((args.length ? args : [NOW]) as [number]));
    }
    static now() {
      return NOW;
    }
  };
}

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

test("Today drawers show no zero badges and close on an action, Escape or outside click", async (t) => {
  const source = await bundle(`
    import { TodayBriefingPopover } from "./components/today-briefing-popover";
    flushSync(() => root.render(
      <TodayBriefingPopover openThreads={[]} suggestions={[]} refresh={()=>{}} />
    ));
  `);
  const view = mountDesktop(source, {
    async invoke(name: string) {
      if (name === "inbox_state") return { items: [], sources: [] };
      return [];
    },
  });
  t.after(() => {
    view.doc.defaultView.unmount();
    view.close();
  });
  const { doc } = view;
  const win = doc.defaultView;
  assert.equal(doc.querySelectorAll(".today-briefing-bar button").length, 2);
  const trigger = await view.button("할 일 열기");
  assert.equal(trigger.textContent, "할 일");
  assert.equal((await view.button("알림 열기")).textContent, "알림");
  assert.ok(!doc.querySelector(".today-briefing-bar .count-badge"));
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
  assert.ok(!content().querySelector(".count-badge"));
  await view.click("추가");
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

test("Today merges overdue, current and remaining work by source and keeps suggestions last", async (t) => {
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
  const todo = { org: "shared", projectId: "", date: "2000-01-01", kind: "todo", content: "" };
  let journal = [
    { ...todo, id: "reply", title: "답장 초안 쓰기", done: false, status: "in-progress" },
    { ...todo, id: "both", date: TODAY, title: "겹치는 일", done: false },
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
            suggestions: ["다음 제안"],
            openThreads: [
              ...journal
                .filter((row) => row.id === "both" && !row.done)
                .map((row) => ({
                  id: "journal:2",
                  sourceKind: "journal",
                  sourceId: row.id,
                  title: row.title,
                  org: row.org,
                  sourceRef: "journal:#2",
                  dueAt: row.date,
                })),
              {
                id: "task",
                title: "미결 항목",
                sourceKind: "routine",
                sourceId: "reminder",
                dueAt: "2099-01-01",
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
    { events: true, configureWindow: freezeClock },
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
  assert.ok(!doc.querySelector(".composer-drawer"));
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
  assert.equal(doc.querySelectorAll(".today-briefing-bar button").length, 2);
  const trigger = await view.button("할 일 열기");
  await view.find(() => trigger.querySelector(".count-badge")?.textContent === "3", "merged count");
  assert.equal(trigger.textContent, "할 일3");
  trigger.click();
  const panel = await view.find(
    () => doc.querySelector('.composer-drawer[aria-label="할 일"]'),
    "tasks",
  );
  assert.equal(panel.querySelector("header .count-badge").textContent, "3");
  assert.doesNotMatch(panel.textContent, /실행 중|확인 필요|최근 대화|미결 [0-9]/u);
  assert.ok(panel.textContent.endsWith("다음 제안"));
  const rows = () => [...panel.querySelectorAll(".brief-row")];
  assert.deepEqual(
    rows().map((el) => el.querySelector(".brief-title").textContent),
    ["답장 초안 쓰기", "겹치는 일", "미결 항목"],
  );
  assert.deepEqual(
    rows().map((el) => el.querySelector(".brief-meta").textContent),
    ["01/01 지남", "오늘", "01/01"],
  );
  assert.deepEqual(
    rows().map((el) => el.querySelector(".brief-label").textContent),
    ["일지", "일지", "리마인더"],
  );
  await view.click("겹치는 일 완료");
  await view.find(
    () => rows().length === 2 && trigger.textContent === "할 일2",
    "deduplicated completion",
  );
  assert.ok(journal.find((row) => row.id === "both")?.done);
  assert.equal(panel.querySelector("header .count-badge").textContent, "2");
  await view.click("답장 초안 쓰기 완료");
  await view.find(() => rows().length === 1, "finished to-do");
  const closed = () =>
    view.find(() => !doc.querySelector(".today-briefing-popover"), "closed briefing");
  const routes: string[] = [];
  win.addEventListener("t2e:navigate", (event: CustomEvent<string>) => routes.push(event.detail));
  await view.click("미결 항목");
  await closed();
  assert.deepEqual(routes, ["routines"]);
  win.attach();
  trigger.click();
  await view.click("추가");
  await closed();
  assert.equal(sends, 1);
  assert.match(doc.querySelector(".today-composer").textContent, /note\.txt/u);
  assert.equal(reads, 3, "read once and once per completion");
});

test("a single click after 30 messages reveals every unread item and synchronizes both directions", async (t) => {
  const code = await bundle(`
   import {useRef} from "react";
   import {ImportantNoticeBadge,useTodayNotices} from "./components/today-notices";
   import {TodayBriefingPopover} from "./components/today-briefing-popover";
   import {VirtualMessages} from "./components/virtual-messages";
   function Thread({length}){
     const scroll=useRef(null);
     const notices=useTodayNotices();
     const messages=Array.from({length},(_,i)=>({id:String(i+1),role:i%2?"assistant":"user",text:"Turn "+i}));
     const session={id:"daily",status:"idle",messages,activities:[],approvals:[],settingsHistory:[],provider:"codex",projectId:"today"};
     return <>
       <ImportantNoticeBadge/>
       <div ref={scroll} className="thread">
         <VirtualMessages session={session} projectId="today" name="Test" scrollRef={scroll} notices={notices}/>
       </div>
       <TodayBriefingPopover openThreads={[]} suggestions={[]} refresh={()=>{}} />
     </>;
   }
   window.show=length=>flushSync(()=>root.render(<Thread length={length}/>));
   window.show(1);
 `);
  const sample = {
    org: "one",
    sourceId: "source",
    service: "slack",
    read: false,
    important: true,
    body: "Details",
    url: "https://local.test/item",
    timestamp: new Date(NOW).toISOString(),
  };
  const items = [
    ...Array.from({ length: 7 }, (_, i) => ({ ...sample, id: String(i), title: `Arrival ${i}` })),
    { ...sample, id: "7", service: "google-calendar", title: "Today event" },
    { ...sample, id: "8", read: true, title: "Read" },
    { ...sample, id: "9", important: false, title: "Filtered" },
  ];
  const marked: string[] = [];
  const view = mountDesktop(
    code,
    {
      async invoke(name: string, args: { id: string; org: string; read: boolean }) {
        if (name === "inbox_state")
          return {
            items: structuredClone(items),
            sources: [{ id: "source", org: "one", service: "google-calendar", enabled: true }],
          };
        if (name === "inbox_mark") {
          assert.equal(args.org, "one");
          marked.push(args.id);
          items[Number(args.id)].read = args.read;
        }
        return [];
      },
    },
    { visible: true, configureWindow: freezeClock },
  );
  const { doc } = view;
  const win = doc.defaultView;
  t.after(() => {
    win.unmount();
    view.close();
  });
  const side = () => doc.querySelector(".important-notice-badge")?.textContent;
  await view.find(
    () => side() === "8" && doc.querySelector(".thread .notice-group-more"),
    "collapsed arrivals",
  );
  const anchor = () =>
    JSON.parse(win.localStorage.getItem("t2e.notice-arrivals:v2:daily") || "{}")["0"]?.after;
  await view.find(() => anchor() === "1", "arrival position");
  const calendar = await view.find(
    () => doc.querySelector('.thread [aria-label="캘린더 알림"]'),
    "original calendar card",
  );
  calendar.querySelector('[aria-label="읽음으로 표시"]').click();
  await view.find(() => side() === "7" && calendar.classList.contains("is-read"), "timeline read");
  await view.click("알림 열기");
  await view.find(
    () => doc.querySelectorAll(".composer-drawer .notice-chat-card").length === 7,
    "timeline read reflected in drawer",
  );
  assert.doesNotMatch(doc.querySelector(".composer-drawer").textContent, /Today event/);
  await view.click("알림 열기");
  await view.find(() => !doc.querySelector(".composer-drawer"), "closed");
  calendar.querySelector('[aria-label="읽지 않음으로 표시"]').click();
  await view.find(() => side() === "8", "restored event");
  marked.length = 0;
  win.show(31);
  assert.ok(!doc.querySelector(".composer-drawer"));
  assert.equal(doc.querySelectorAll(".today-briefing-bar button").length, 2);
  const trigger = await view.button("알림 열기");
  assert.equal(trigger.textContent, "알림8");
  assert.equal(trigger.querySelector(".count-badge").dataset.tone, "warning");
  trigger.click();
  const panel = await view.find(
    () => doc.querySelector('.composer-drawer[aria-label="알림"]'),
    "notices",
  );
  const rows = () => panel.querySelectorAll(".notice-chat-card");
  const synced = (n: number) =>
    [
      side(),
      trigger.querySelector(".count-badge")?.textContent,
      panel.querySelector("header .count-badge")?.textContent,
    ].every((v) => v === (n ? String(n) : undefined)) && rows().length === n;
  assert.ok(synced(8));
  assert.equal(anchor(), "1");
  assert.match(panel.textContent, /Arrival 0/);
  assert.match(panel.textContent, /Today event/);
  assert.doesNotMatch(panel.textContent, /더 보기|Filtered|Read/);
  const actions = ["원문 보기", "답장하기", "할 일 추가", "읽음으로 표시"].map((label) =>
    panel.querySelector(`.notice-card-actions [aria-label="${label}"]`),
  );
  assert.ok(actions.every((el) => el?.dataset.size === "icon-xs" && !el.textContent.trim()));
  assert.ok(!panel.querySelector(".notice-chat-card footer"));
  rows()[0].querySelector('[aria-label="읽음으로 표시"]').click();
  await view.find(() => synced(7), "drawer read");
  await view.click("모두 읽음");
  await view.find(() => synced(0), "all read");
  assert.deepEqual(marked.sort(), ["0", "1", "2", "3", "4", "5", "6", "7"]);
});
