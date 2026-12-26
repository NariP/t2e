import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import { moodLabels } from "../src/components/bot-home-policy.ts";
import { proposedBotsLabel, rosterLine } from "../src/components/bot-roster-policy.ts";
import { emptyColumn, journalTitle } from "../src/components/journal-policy.ts";
import {
  closedSuggestionMessage,
  suggestionFieldLabels,
  suggestionKindLabels,
} from "../src/components/suggestions-policy.ts";
import { textFor } from "../src/lib/translation.ts";

const src = resolve(import.meta.dirname, "../src");
const bundle = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
      import { botTaskSummary } from "./components/bot-flows-live";
      import { waitingLabel } from "./components/task-results";
      import { noticeAge, noticeServiceLabel } from "./components/today-notices";
      import { textFor } from "./lib/translation";
      window.lib = { botTaskSummary, waitingLabel, noticeAge, noticeServiceLabel, textFor };
    `,
  },
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "empty", ".webp": "dataurl", ".png": "dataurl", ".svg": "dataurl" },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env.DEV": "false",
    "import.meta.env.MODE": '"test"',
  },
});

type Lib = Record<string, (...args: unknown[]) => unknown>;
async function lib(t: TestContext) {
  const view = mountDesktop((await bundle).outputFiles[0].text, { invoke: async () => null });
  t.after(() => view.close());
  return (view.doc.defaultView as unknown as { lib: Lib }).lib;
}

const now = Date.parse("2026-03-01T10:00:00Z");
const counts = { warn: 1, failed: 0, running: 2, waiting: 0, done: 0, today: 0 };
const report = { internal: true, text: "[Bot report] 3 tasks\nSummarize the results." };
const storedReport = { internal: true, text: "[봇 보고] 3건" };
const oneReport = { internal: true, text: "[Bot report] 1 task\nSummarize the results." };
const handoff = {
  internal: true,
  text: "[Assigned notification] #4\nSuggest how to handle this notification.",
};
const storedHandoff = { internal: true, text: "[맡긴 알림] #4 propose a reply" };

const english = {
  age: ["Just now", "5 min ago", "2 hr ago", "1 day ago", "3 days ago", "Scheduled"],
  service: "Calendar",
  summary: ["Needs attention 1 · In progress 2", "No open tasks"],
  waiting: [
    "Waiting in line because the limit for running at once is reached…",
    "3 tasks are done. Summarizing the results…",
    "Thinking…",
    "3 tasks are done. Summarizing the results…",
    "The task is done. Summarizing the results…",
    "Reading new notifications and sorting out to-dos…",
    "Reading new notifications and sorting out to-dos…",
  ],
  roster: ["New notifications 2 · Invoice", "1 suggestion", "3 suggestions", "2 proposed bots"],
  journal: ["This week's to-dos", "Today's to-dos", "Journal & To-dos", "Nothing waiting."],
  suggestions: ["Assign to a bot", "Runner", "You hid this suggestion."],
  mood: "Waiting for a decision",
};

const korean = {
  age: ["방금", "5분 전", "2시간 전", "1일 전", "3일 전", "예정"],
  service: "캘린더",
  summary: ["확인 필요 1 · 진행 중 2", "열린 task 없음"],
  waiting: [
    "동시에 돌릴 수 있는 수가 차서 순서를 기다리는 중이에요…",
    "task 3개가 끝났어요. 결과를 정리하는 중…",
    "생각하는 중…",
    "task 3개가 끝났어요. 결과를 정리하는 중…",
    "task가 끝났어요. 결과를 정리하는 중…",
    "새 알림을 읽고 할 일을 정리하는 중…",
    "새 알림을 읽고 할 일을 정리하는 중…",
  ],
  roster: ["새 알림 2 · Invoice", "제안 1개가 있어요", "제안 3개가 있어요", "제안된 봇 2개"],
  journal: ["주간 할 일", "오늘 할 일", "일지·투두", "대기 항목이 없어요."],
  suggestions: ["봇에게 맡기기", "실행기", "숨긴 제안이에요."],
  mood: "결정 대기",
};

for (const [language, words] of [
  ["en", english],
  ["ko", korean],
] as const) {
  test(`Today and bot helper text follows the display language (${language})`, async (t) => {
    const { botTaskSummary, waitingLabel, noticeAge, noticeServiceLabel } = await lib(t);
    const text = textFor(language);
    const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();
    assert.deepEqual(
      [ago(10), ago(300), ago(7200), ago(86400), ago(3 * 86400), ago(-60)].map((at) =>
        noticeAge(at, now, text),
      ),
      words.age,
    );
    assert.equal(noticeServiceLabel("google-calendar", text), words.service);
    assert.deepEqual(
      [botTaskSummary(counts, text), botTaskSummary({ ...counts, warn: 0, running: 0 }, text)],
      words.summary,
    );
    assert.deepEqual(
      [
        waitingLabel({ status: "queued" }, undefined, text),
        waitingLabel({ status: "running" }, report, text),
        waitingLabel({ status: "running" }, undefined, text),
        waitingLabel({ status: "running" }, storedReport, text),
        waitingLabel({ status: "running" }, oneReport, text),
        waitingLabel({ status: "running" }, handoff, text),
        waitingLabel({ status: "running" }, storedHandoff, text),
      ],
      words.waiting,
    );
    const line = { alerts: 0, suggestions: 1, showSuggestion: true, line: "idle" };
    assert.deepEqual(
      [
        rosterLine(text, { ...line, alerts: 2, firstTitle: "Invoice" }),
        rosterLine(text, line),
        rosterLine(text, { ...line, suggestions: 3 }),
        proposedBotsLabel(text, 2),
      ],
      words.roster,
    );
    const title = { brief: false, period: "day", readOnly: false, compact: false, todoOnly: false };
    assert.deepEqual(
      [
        journalTitle(text, { ...title, brief: true, period: "week" }),
        journalTitle(text, { ...title, compact: true }),
        journalTitle(text, title),
        emptyColumn(text, "waiting"),
      ],
      words.journal,
    );
    assert.deepEqual(
      [
        suggestionKindLabels(text).assign,
        suggestionFieldLabels(text).provider,
        closedSuggestionMessage(text, { status: "dismissed" }),
      ],
      words.suggestions,
    );
    assert.equal(moodLabels(text).wait, words.mood);
  });
}
