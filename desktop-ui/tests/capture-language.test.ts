import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

type Language = "en" | "ko";
type Words = { text: string[]; labels?: string[] };
type Case = { name: string; setup?: string; component: string; en: Words; ko: Words };

const todo = {
  id: "e1",
  org: "personal",
  projectId: "",
  date: "2026-12-20",
  kind: "todo",
  title: "Buy milk",
  content: "",
  done: false,
  tentative: true,
  captureState: "pending",
  reminderId: "r1",
  checklist: [
    { text: "Milk", done: true },
    { text: "Eggs", done: false },
  ],
  source: { sessionId: "s1", messageId: "m1", text: "" },
};

const routine = {
  id: "r1",
  purpose: "reminder",
  spaceId: "",
  name: "Call mom",
  provider: "claude",
  prompt: "",
  model: null,
  effort: null,
  nextRun: "2026-12-21T09:00:00Z",
  repeat: "",
  enabled: true,
  lastStatus: null,
  lastSession: null,
  afterRoutine: "r0",
  source: { sessionId: "s1", messageId: "m1", text: "Remind me" },
};

const nativeRoutine = {
  id: "r1",
  enabled: true,
  nextAt: null,
  last: null,
  spec: {
    name: "Call mom",
    spaceId: "",
    prompt: "",
    options: { runner: "claude", model: "", effort: null },
    whenBusy: "skip",
    trigger: { kind: "after", parent: "r0", on: "success" },
  },
};

const opened = (request: object) => `
  import { CapturePanelHost } from "./components/capture-panel";
  import { openCapture } from "./lib/capture-records";
  import { useEffect } from "react";
  function Opened() {
    useEffect(() => openCapture(${JSON.stringify(request)}), []);
    return <CapturePanelHost />;
  }`;

const cases: Case[] = [
  {
    name: "capture list",
    setup: opened({ view: "todo" }),
    component: "<Opened />",
    en: {
      text: [
        "Organized records",
        "Check and edit the items you saved in chats right here.",
        "To-do",
        "Memo",
        "Notifications",
        "Recently saved",
        "Undecided",
        "2026-12-20 · To-do · Original kept · Category needs attention",
      ],
      labels: ["Saved record types", "Account tag", "Record period"],
    },
    ko: {
      text: [
        "정리한 기록",
        "채팅에서 저장한 항목을 여기서 그대로 확인하고 수정해요.",
        "할 일",
        "메모",
        "알림",
        "최근 저장",
        "미정",
        "2026-12-20 · 할 일 · 원문 보관됨 · 분류 확인 필요",
      ],
      labels: ["저장한 기록 종류", "계정 태그", "기록 기간"],
    },
  },
  {
    name: "capture entry editor",
    setup: opened({ view: "todo", id: "e1" }),
    component: "<Opened />",
    en: {
      text: [
        "Back to list",
        "Original message",
        "Check it in the original chat.",
        "Title",
        "Topic",
        "Record date",
        "Not decided yet",
        "Content",
        "This record has a notification.",
        "View notification",
        "Save",
      ],
      labels: [
        "Go to the original message",
        "Record type",
        "Record date: 2026-12-20",
        "To-do status",
        "Delete record",
      ],
    },
    ko: {
      text: [
        "목록으로",
        "원래 메시지",
        "원문 대화에서 확인하세요.",
        "제목",
        "주제",
        "기록 날짜",
        "아직 미정이에요",
        "내용",
        "연결된 알림이 있어요.",
        "연결된 알림 보기",
        "저장",
      ],
      labels: [
        "원래 메시지로 이동",
        "기록 종류",
        "기록 날짜: 2026-12-20",
        "할 일 상태",
        "기록 삭제",
      ],
    },
  },
  {
    name: "capture reminder list",
    setup: opened({ view: "reminders" }),
    component: "<Opened />",
    en: {
      text: [
        "Notification and task schedules in one place.",
        "Task · Schedule on · After the preceding task is done",
      ],
    },
    ko: {
      text: ["알림과 작업 예약을 모았어요.", "작업 · 예약 켜짐 · 선행 작업 완료 후"],
    },
  },
  {
    name: "capture reminder editor",
    setup: opened({ view: "reminders", id: "r1" }),
    component: "<Opened />",
    en: {
      text: [
        "Runs on: Mac · Runs only while the Mac and T2E are on.",
        "This schedule runs after the preceding routine is done.",
        "Turn on the notification schedule",
        "Last result: Hasn't run yet",
        "Save",
      ],
    },
    ko: {
      text: [
        "실행 위치: Mac · Mac과 티투이가 켜져 있어야 실행돼요.",
        "선행 루틴 완료 후 실행하는 예약이에요.",
        "알림 예약 켜기",
        "최근 결과: 아직 실행하지 않았어요",
        "저장",
      ],
    },
  },
  {
    name: "capture receipts",
    setup: `import { CaptureReceipts } from "./components/capture-receipts";
      const entries = [${JSON.stringify({ ...todo, captureState: "ready" })}];
      const routines = [${JSON.stringify(routine)}];`,
    component:
      '<CaptureReceipts entries={entries} routines={routines} sessionId="s1" messageId="m1" running={false} />',
    en: {
      text: [
        "Added to to-dos",
        "Undecided",
        "2026-12-20 · T2E record",
        "1/2 checked",
        "Notification scheduled",
        "After the preceding task is done · Mac",
        "Runs while the Mac and T2E are on",
      ],
      labels: ["What this message saved"],
    },
    ko: {
      text: [
        "할 일에 추가됨",
        "미정",
        "2026-12-20 · 티투이 기록",
        "1/2개 확인",
        "알림 예약됨",
        "선행 작업 완료 후 · Mac",
        "Mac과 티투이가 켜져 있을 때 실행",
      ],
      labels: ["이 메시지의 저장 결과"],
    },
  },
  {
    name: "capture shortcuts",
    setup: 'import { CaptureShortcuts } from "./components/capture-receipts";',
    component: "<CaptureShortcuts />",
    en: {
      text: ["Today's to-dos", "Scheduled notifications", "Recently saved"],
      labels: ["Today's record shortcuts", "View all memos"],
    },
    ko: {
      text: ["오늘 할 일", "예정 알림", "최근 저장"],
      labels: ["오늘 기록 바로가기", "메모 모아보기"],
    },
  },
];

function invoke(command: string, args: Record<string, unknown>) {
  if (command === "plugin:event|listen") return 1;
  if (command === "read_app_data") return args.key === "journal" ? [todo] : [];
  if (command === "routines_control") return [nativeRoutine];
  return null;
}

async function render(t: TestContext, item: Case, language: Language) {
  const view = await renderComponent(t, {
    setup: item.setup,
    component: item.component,
    invoke,
    language,
  });
  const words = item[language];
  const body = () => view.doc.body.textContent ?? "";
  const labels = () =>
    [...view.doc.querySelectorAll("[aria-label]")].map((node) => node.getAttribute("aria-label"));
  await view.find(
    () =>
      words.text.every((word) => body().includes(word)) &&
      (words.labels ?? []).every((label) => labels().includes(label)),
    item.name,
  );
  return { body: body(), labels: labels(), words };
}

for (const item of cases)
  for (const language of ["en", "ko"] as const)
    test(`the ${item.name} speaks the display language (${language})`, async (t) => {
      const { body, labels, words } = await render(t, item, language);
      for (const word of words.text) assert.ok(body.includes(word), word);
      for (const label of words.labels ?? []) assert.ok(labels.includes(label), label);
    });
