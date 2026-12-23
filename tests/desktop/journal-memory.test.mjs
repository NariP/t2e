import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openConversation, ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { conversationApp } from "./conversation-helpers.mjs";
import { waitFor } from "./dom-fixture.mjs";

const organizations = {
  organizations: [
    { id: "personal", name: "Personal", color: "#487b69" },
    { id: "studio", name: "Studio", color: "#335577" },
  ],
  current: "personal",
  accounts: [],
  defaults: [],
};

async function project(app, name, org = "personal") {
  const path = join(app.root, name);
  await mkdir(path, { recursive: true });
  const act = (request) => app.backend.invoke("workspace_mutate", { request });
  const { id } = await act({ kind: "connectProject", org, path });
  return id;
}

async function send(view, h, text) {
  const box = await view.find(
    () => view.doc.querySelector('textarea[aria-label="프로젝트 작업 요청"]:not(:disabled)'),
    "project composer",
  );
  h.type(box, text);
  const submit = await view.find(
    () => view.doc.querySelector('button[aria-label="이어서 실행"]:enabled'),
    "ready to send the next request",
  );
  submit.click();
}

async function choose(view, h, label, option) {
  const trigger = await view.find(
    () => view.doc.querySelector(`[role="combobox"][aria-label="${label}"]:not([data-disabled])`),
    `${label} select`,
  );
  h.key(trigger, "Enter");
  const item = await view.find(() => h.byText('[role="option"]', option), `${option} option`);
  item.click();
  await view.find(
    () =>
      view.doc
        .querySelector(`[role="combobox"][aria-label="${label}"]`)
        ?.textContent.includes(option),
    `${option} chosen`,
  );
}

const poll = (read, name) => waitFor(read, name, { timeout: 5000, interval: 15 });

async function openJournal(view, h) {
  h.key(await view.button("더 보기"), "Enter");
  const item = await view.find(() => h.byText('[role="menuitem"]', "일지·투두"), "journal menu");
  item.click();
  return view.find(() => view.doc.querySelector(".journal-page"), "journal page");
}

const journalEntry = (view, title) =>
  [...view.doc.querySelectorAll("article.journal-entry")].find((a) =>
    a.querySelector("strong")?.textContent.includes(title),
  );
const column = (view, title) =>
  journalEntry(view, title)?.closest(".journal-column")?.querySelector("h3")?.firstChild
    ?.textContent;
const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const TODAY = new Date(2026, 2, 10, 12).getTime();
function freezeClock(window) {
  const Real = window.Date;
  window.Date = class extends Real {
    constructor(...args) {
      super(...(args.length ? args : [TODAY]));
    }
    static now() {
      return TODAY;
    }
  };
}

async function pickDate(view, h, date) {
  const calendar = await view.find(() => {
    const trigger = view.doc.querySelector('button[aria-label^="일지 날짜:"]');
    if (trigger?.getAttribute("aria-expanded") === "false") trigger.click();
    return view.doc.querySelector(".ui-calendar");
  }, "calendar");
  const target = `${date.getFullYear()}년 ${date.getMonth() + 1}월`;
  for (let i = 0; i < 24 && !calendar.textContent.includes(target); i++) {
    const now = calendar.querySelector(".ui-calendar-head").textContent;
    const [, y, m] = /(\d+)년 (\d+)월/.exec(now);
    const later = Number(y) * 12 + Number(m) < date.getFullYear() * 12 + date.getMonth() + 1;
    calendar.querySelector(`button[aria-label="${later ? "다음 달" : "이전 달"}"]`).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  [...calendar.querySelectorAll(".ui-calendar-grid button")]
    .find((b) => b.textContent === String(date.getDate()))
    .click();
  await view.find(
    () => view.doc.querySelector(`button[aria-label="일지 날짜: ${iso(date)}"]`),
    `${iso(date)} picked`,
  );
}

async function period(view, h, label) {
  const tab = await view.find(() => h.byText('[role="tab"]', label), `${label} tab`);
  h.mouse(tab);
  await view.find(() => tab.getAttribute("data-state") === "active", `${label} active`);
}

async function write(view, h, kind, { title, tag, project, content }) {
  await view.click(kind);
  const box = await view.find(
    () => view.doc.querySelector('input[aria-label="기록 제목"]'),
    "title",
  );
  h.type(box, title);
  await choose(view, h, "계정 태그", tag);
  if (project) await choose(view, h, "기록 프로젝트", project);
  h.type(view.doc.querySelector('textarea[aria-label="기록 내용"]'), content);
  await view.click("저장");
  await view.find(() => journalEntry(view, title), `${title} saved`);
}

const messages = (view) => [...view.doc.querySelectorAll("article")].map((a) => a.textContent);

test("the agent searches only its own project memory, asks before remembering, and saves memory and completed todos the screens then show", async (t) => {
  const app = await conversationApp(t, { organizations }, { configureWindow: freezeClock });
  const briefs = await project(app, "Briefs");
  const accounts = await project(app, "Accounts");
  const remember = (space, text) =>
    app.backend.invoke("workspace_mutate", {
      request: { kind: "saveMemory", space, id: null, text, category: "note" },
    });
  await remember(accounts, "Private fixture deadline");
  await remember(briefs, "Print fixture deadline");
  const act = (request) => app.backend.invoke("workspace_mutate", { request });
  const { id: thread } = await act({ kind: "newThread", space: briefs, title: "Project editor" });
  const day = iso(new Date(TODAY));
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      "Save the proof plan": [
        {
          action: "memory_save",
          args: { kind: "decision", title: "Proof plan", content: "Send the proof on Thursday." },
        },
        {
          action: "journal_save",
          args: { kind: "todo", date: day, title: "Check the proof", content: "Print shop" },
        },
        { action: "todo_update", args: { id: 1, done: true, evidence: "Proof receipt #17" } },
      ],
    }),
  );
  const view = await app.restart();
  const h = ui(view);
  await openConversation(view, "Project editor");
  const notes = () =>
    app.backend.invoke("workspace_query", { request: { kind: "memories", space: briefs } });

  await send(view, h, "Save the proof plan");
  await poll(
    async () => (await notes()).some((n) => n.text.includes("Send the proof on Thursday.")),
    "memory saved by the agent tool",
  );
  const stored = await notes();
  assert.ok(stored.some((n) => n.category === "note" && n.text === "Print fixture deadline"));
  assert.ok(
    !(
      await app.backend.invoke("workspace_query", {
        request: { kind: "memories", space: accounts },
      })
    ).some((n) => n.text.includes("Proof plan")),
  );

  await send(view, h, "Fixture search project deadline");
  await view.find(
    () => messages(view).some((m) => m.includes("Print fixture deadline")),
    "scoped memory search",
  );
  assert.ok(!view.doc.body.textContent.includes("Private fixture deadline"));

  await send(view, h, "Fixture request project memory");
  await view.click("거절");
  await view.find(
    () => ![...view.doc.querySelectorAll("button")].some((b) => b.textContent.trim() === "거절"),
    "denied request closes",
  );
  assert.ok(!(await notes()).some((n) => n.text === "Issue the second proof."));
  await send(view, h, "Fixture request project memory");
  await view.click("이번만 허용");
  await poll(
    async () => (await notes()).some((n) => n.text === "Issue the second proof."),
    "approved memory",
  );
  assert.equal(
    (await notes()).filter((n) => n.category === "decision" && n.text === "Issue the second proof.")
      .length,
    1,
  );

  await view.click("추가 메뉴");
  await view.click("메모리");
  const panel = await view.find(
    () =>
      [...view.doc.querySelectorAll(".tool-pane")].find(
        (p) =>
          p.textContent.includes("프로젝트 메모리") &&
          p.textContent.includes("Send the proof on Thursday.") &&
          p.textContent.includes("Issue the second proof."),
      ),
    "project memory panel",
  );
  assert.ok(!panel.textContent.includes("Private fixture deadline"));

  await openJournal(view, h);
  const entry = await view.find(
    () =>
      [...view.doc.querySelectorAll("article.journal-entry")].find((a) =>
        a.textContent.includes("Check the proof"),
      ),
    "agent todo on the journal board",
  );
  await view.find(
    () => entry.textContent.includes("Briefs") && entry.textContent.includes("Proof receipt #17"),
    "project and completion evidence",
  );
  assert.ok(entry.closest(".journal-column").textContent.startsWith("완료"));
  await act({
    kind: "queueSubmission",
    thread,
    request: randomUUID(),
    text: "Queued after the finished runs",
    first: false,
    attachments: [],
  });
  const queued = await app.backend.invoke("workspace_query", {
    request: { kind: "followups", id: thread },
  });
  assert.ok(queued.some((row) => row.text === "Queued after the finished runs"));
});

test("the journal keeps todos and notes by date, tag and project, moves a todo through its states to done with completion proof, and shows day, week and month ranges", async (t) => {
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations },
    configureWindow: freezeClock,
  });
  await project(app, "Briefs");
  await project(app, "Mood", "studio");
  let view = await app.restart();
  let h = ui(view);
  await openJournal(view, h);
  await write(view, h, "할 일 추가", {
    title: "Invoice review",
    tag: "Personal",
    project: "Briefs",
    content: "Use the April ledger",
  });
  const todo = journalEntry(view, "Invoice review");
  assert.match(todo.textContent, /Personal/);
  assert.match(todo.textContent, /Briefs/);
  assert.match(todo.textContent, /Use the April ledger/);
  assert.equal(column(view, "Invoice review"), "할 일");
  await choose(view, h, "Invoice review 상태", "진행 중");
  await view.find(() => column(view, "Invoice review") === "진행 중", "in progress");
  await choose(view, h, "Invoice review 상태", "완료");
  const proof = await view.find(
    () => view.doc.querySelector('input[aria-label="완료 근거"]'),
    "completion proof input",
  );
  h.type(proof, "April ledger checked");
  await view.click("완료 확인");
  await view.find(
    () =>
      column(view, "Invoice review") === "완료" &&
      journalEntry(view, "Invoice review").textContent.includes("완료 근거") &&
      journalEntry(view, "Invoice review").textContent.includes("April ledger checked"),
    "done with completion proof",
  );
  await write(view, h, "일지 작성", {
    title: "Mood board notes",
    tag: "Studio",
    project: "Mood",
    content: "Palette chosen",
  });
  assert.ok(journalEntry(view, "Mood board notes").closest(".journal-notes"));
  await choose(view, h, "계정 태그 필터", "Studio");
  await view.find(
    () => !journalEntry(view, "Invoice review") && journalEntry(view, "Mood board notes"),
    "studio tag only",
  );
  await choose(view, h, "계정 태그 필터", "Personal");
  await view.find(
    () => journalEntry(view, "Invoice review") && !journalEntry(view, "Mood board notes"),
    "personal tag only",
  );
  await choose(view, h, "계정 태그 필터", "모든 태그");

  const now = new Date(TODAY);
  const monday = new Date(now.getFullYear(), now.getMonth() + 1, 8, 12);
  while (monday.getDay() !== 1) monday.setDate(monday.getDate() + 1);
  const shift = (days) => {
    const d = new Date(monday);
    d.setDate(d.getDate() + days);
    return d;
  };
  await pickDate(view, h, monday);
  await write(view, h, "일지 작성", {
    title: "Planning notes",
    tag: "Personal",
    content: "Quarter plan",
  });
  assert.ok(!journalEntry(view, "Invoice review"));
  await pickDate(view, h, shift(2));
  await view.find(() => !journalEntry(view, "Planning notes"), "other day hides the note");
  await period(view, h, "주간");
  await view.find(() => journalEntry(view, "Planning notes"), "week shows the note");
  assert.match(view.doc.querySelector(".journal-range").textContent, new RegExp(iso(monday)));
  await pickDate(view, h, shift(14));
  await view.find(() => !journalEntry(view, "Planning notes"), "later week hides the note");
  await period(view, h, "월간");
  await view.find(() => journalEntry(view, "Planning notes"), "month shows the note");

  view = await app.restart();
  h = ui(view);
  await openJournal(view, h);
  await view.find(
    () =>
      column(view, "Invoice review") === "완료" &&
      journalEntry(view, "Invoice review").textContent.includes("완료 근거") &&
      journalEntry(view, "Invoice review").textContent.includes("April ledger checked") &&
      journalEntry(view, "Mood board notes"),
    "saved records after reopening",
  );
});
