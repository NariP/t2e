import assert from "node:assert/strict";
import { test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";
import { lessonSourceLabel, logSourceLabel, openThreadLabel } from "../src/lib/bot-memory.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

const view = {
  sections: {
    soul: ["Calm release manager"],
    facts: [],
    doNot: [],
    other: ["Always check PR status"],
    lessons: [
      {
        key: "cli",
        text: "Use the logged-in CLI first",
        origin: "feedback",
        updatedAt: 1797000000,
      },
    ],
  },
  openThreads: [{ kind: "needsInput", id: "t1", title: "Draft copy", detail: "Which headline?" }],
  limits: { lineChars: 8000, lessons: 30, lessonChars: 3000 },
};

const fields = (t: Parameters<typeof renderComponent>[0], tab: string) =>
  renderComponent(t, {
    component: `<BotMemoryFields botId="b" view={view} draft={draftFromView(view)} tab=${JSON.stringify(tab)} disabled={false} onTab={() => {}} onDraft={(next) => { window.lastDraft = next; }} />`,
    setup: `
      import { BotMemoryFields } from "./components/bot-memory-editor";
      import { draftFromView } from "./lib/bot-memory";
      const view = ${JSON.stringify(view)};
    `,
  });

test("bot settings show six memory slots and the work log tab with legacy text under Other", async (t) => {
  const { doc } = await fields(t, "other");
  const tabs = [...doc.querySelectorAll('[role="tab"]')].map((el) => el.textContent);
  assert.deepEqual(tabs, [
    "SOUL",
    "Curated Facts",
    "Do-Not Rules",
    "Lessons",
    "Open Threads",
    "기타",
    "작업 일지",
  ]);
  const field = doc.querySelector('textarea[aria-label="기타 기억"]') as HTMLTextAreaElement;
  assert.equal(field.value, "Always check PR status");
});

test("lessons show their source and can be removed from the draft by key", async (t) => {
  const { doc, user, screen } = await fields(t, "lessons");
  const panel = doc.querySelector('[role="tabpanel"][data-state="active"]')?.textContent ?? "";
  assert.match(panel, /Use the logged-in CLI first/);
  assert.match(panel, /대화 반응/);
  await user.click(
    screen.getByRole("button", { name: "배운 점 지우기: Use the logged-in CLI first" }),
  );
  const draft = (doc.defaultView as unknown as { lastDraft: { lessonKeys: string[] } }).lastDraft;
  assert.equal(JSON.stringify(draft.lessonKeys), "[]");
});

test("open threads are read-only items from live work", async (t) => {
  const { doc } = await fields(t, "openThreads");
  const panel = doc.querySelector('[role="tabpanel"][data-state="active"]');
  assert.match(panel?.textContent ?? "", /Draft copy.*입력 필요 · Which headline\?/);
  assert.ok(!panel?.querySelector("textarea"));
});

test("bot memory sources and open thread kinds", () => {
  const run = (t: Text) => [
    logSourceLabel(t, "migration"),
    logSourceLabel(t, ""),
    logSourceLabel(t, "chat"),
    ...["task", "needsInput", "approval", "question", "other"].map((k) => openThreadLabel(t, k)),
    ...["bot", "feedback", "user", "import"].map((k) => lessonSourceLabel(t, k)),
  ];
  assert.deepEqual(run(textFor("ko")), [
    "예전 기억에서 옮김",
    "출처 없음",
    "chat",
    "진행 중",
    "입력 필요",
    "승인 대기",
    "질문 대기",
    "대기",
    "봇",
    "대화 반응",
    "직접 씀",
    "import",
  ]);
  assert.deepEqual(run(textFor("en")), [
    "Moved from older memory",
    "No source",
    "chat",
    "In progress",
    "Needs input",
    "Waiting for approval",
    "Waiting for an answer",
    "Waiting",
    "Bot",
    "Chat reaction",
    "Written by you",
    "import",
  ]);
});
