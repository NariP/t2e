import assert from "node:assert/strict";
import { test } from "node:test";
import { freezeClock } from "../../tests/support/ui-clock.mjs";
import { fakeCommands, renderComponent } from "../../tests/support/ui.mjs";
import {
  classifyOpenThreadDue,
  openThreadDueMeta,
  openThreadSourceLabel,
} from "../src/lib/open-threads.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

const NOW = "2026-12-12T10:00:00.000Z";
const threads = [
  {
    id: "journal:1",
    org: "personal",
    sourceKind: "journal",
    sourceId: "1",
    sourceRef: "msg:#42",
    title: "Cancel renewal",
    dueAt: null,
    projectId: "proj-1",
    routineId: null,
  },
  {
    id: "notice:9",
    org: "work",
    sourceKind: "notice",
    sourceId: "9",
    sourceRef: "https://example.invalid/thread/9",
    title: "Reply to vendor quote",
    dueAt: "2026-12-10T08:00:00.000Z",
    projectId: null,
    routineId: null,
  },
  {
    id: "mail:3",
    org: "work",
    sourceKind: "mail",
    sourceId: "3",
    sourceRef: "mail:#3",
    title: "Send the invoice",
    dueAt: "2026-12-12T18:00:00.000Z",
    projectId: null,
    routineId: null,
  },
  {
    id: "routine:r1",
    org: "personal",
    sourceKind: "routine",
    sourceId: "r1",
    sourceRef: "routine:#r1",
    title: "Morning follow-up",
    dueAt: "2026-12-15T09:00:00.000Z",
    projectId: "proj-1",
    routineId: "r1",
  },
];

test("a due date is overdue once passed, soon within a day, scheduled after that and none when missing", () => {
  const now = Date.parse(NOW);
  const cases = [
    ["2026-12-10T08:00:00.000Z", "overdue"],
    ["2026-12-12T18:00:00.000Z", "soon"],
    ["2026-12-15T09:00:00.000Z", "scheduled"],
    ["2026-12-10", "overdue"],
    ["2026-12-14", "scheduled"],
    [null, "none"],
    ["someday", "none"],
  ] as const;
  for (const [dueAt, state] of cases)
    assert.equal(classifyOpenThreadDue(dueAt, now), state, String(dueAt));
});

test("the open threads card shows each thread's source, due badge and reference, and acts on the thread pressed", async (t) => {
  const view = await renderComponent(t, {
    configureWindow: freezeClock(Date.parse(NOW)),
    setup: `import { OpenThreadsCard } from "./components/today-workspace";
      const threads = ${JSON.stringify(threads)};
      window.calls = [];
      const note = (what) => (thread) => window.calls.push(what + ":" + thread.id);`,
    component: `<OpenThreadsCard items={threads} onOpenSource={note("open")}
      onComplete={note("complete")} onArchive={note("archive")} />`,
    invoke: fakeCommands({}),
    language: "en",
  });
  const rows = view.screen.getAllByRole("listitem").map((row) => row.textContent ?? "");
  const expected = [
    ["To-do", "msg:#42", "Cancel renewal", "Open source"],
    ["Needs a reply", "Overdue", "2026-12-10", "Reply to vendor quote", "Open source"],
    ["mail", "Due soon", "2026-12-12", "Send the invoice", "Open source"],
    ["Reminder", "Scheduled", "Routine", "2026-12-15", "Morning follow-up", "Open routine"],
  ];
  assert.equal(rows.length, expected.length);
  expected.forEach((words, row) => {
    for (const word of words) assert.ok(rows[row]?.includes(word), `${word} in ${rows[row]}`);
  });
  assert.doesNotMatch(rows[0] ?? "", /Overdue|Due soon|Scheduled/u);
  await view.user.click(view.screen.getByRole("button", { name: "Open routine" }));
  await view.user.click(view.screen.getAllByRole("button", { name: "Open source" })[1]);
  await view.user.click(view.screen.getAllByRole("button", { name: "Done" })[0]);
  await view.user.click(view.screen.getAllByRole("button", { name: "Archive" })[2]);
  assert.deepEqual(
    [...view.doc.defaultView.calls],
    ["open:routine:r1", "open:notice:9", "complete:journal:1", "archive:mail:3"],
  );
});

test("open thread sources and due dates", () => {
  const run = (t: Text) => [
    ["journal", "notice", "routine", "mail"].map((k) => openThreadSourceLabel(t, k)),
    (["overdue", "soon", "scheduled"] as const).map((s) => openThreadDueMeta(t, s).label),
  ];
  assert.deepEqual(run(textFor("ko")), [
    ["할 일", "답장 필요", "리마인더", undefined],
    ["마감 지남", "마감 임박", "예정"],
  ]);
  assert.deepEqual(run(textFor("en")), [
    ["To-do", "Needs a reply", "Reminder", undefined],
    ["Overdue", "Due soon", "Scheduled"],
  ]);
});
