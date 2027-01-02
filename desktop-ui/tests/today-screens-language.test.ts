import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { renderComponent, waitFor } from "../../tests/support/ui.mjs";

type Language = "en" | "ko";

const day = "2026-03-01";
const journal = [
  {
    id: "j1",
    org: "shared",
    projectId: "",
    date: day,
    kind: "todo",
    title: "Pay rent",
    content: "",
    done: false,
  },
  {
    id: "j2",
    org: "shared",
    projectId: "",
    date: day,
    kind: "journal",
    title: "Notes",
    content: "",
    done: false,
  },
];
const notice = {
  id: "n1",
  sourceId: "s1",
  org: "personal",
  service: "gmail",
  title: "Invoice",
  body: "Please pay",
  url: "",
  timestamp: "2026-03-01T09:00:00Z",
  important: false,
  reason: "",
  read: false,
  archived: false,
  context: { sender: "", location: "", kind: "mail", mentionedYou: null },
};
const task = {
  item: {
    id: "t1",
    org: "personal",
    sourceKind: "routine",
    sourceId: "r1",
    sourceRef: "ref",
    title: "Water plants",
  },
  due: { time: 0, label: "03/01" },
};

async function screens(t: TestContext, language: Language) {
  const view = await renderComponent(t, {
    language,
    setup: `
      import { JournalPanel } from "./components/journal-panel";
      import { TodayBriefList } from "./components/today-brief-list";
      import { NoticeGroups } from "./components/today-notices";
      import { NotificationInbox } from "./components/notification-inbox";
      import { setOrganizations } from "./lib/orgs";
      setOrganizations([{ id: "personal", name: "Personal" }]);
      const notices = [${JSON.stringify(notice)}];
      const tasks = [${JSON.stringify(task)}];
      function Screens() {
        return (
          <>
            <div id="journal"><JournalPanel org="all" initialDate="${day}" /></div>
            <div id="brief">
              <TodayBriefList tasks={tasks} suggestions={["Try this"]} error="" readOnly={false} refresh={() => {}} close={() => {}} />
            </div>
            <div id="notices"><NoticeGroups notices={notices} /></div>
            <div id="inbox"><NotificationInbox org="all" remote /></div>
          </>
        );
      }
    `,
    component: "<Screens />",
    invoke: async (command: string, args?: { key?: string }) => {
      if (command === "read_app_data") return args?.key === "journal" ? journal : null;
      if (command === "inbox_state") return { sources: [], items: [] };
      if (command === "workspace_query") return { revision: "1", rows: {} };
      if (command === "plugin:event|listen") return 1;
      return null;
    },
  });
  return view;
}

const english = {
  journal: {
    title: "Journal & To-dos",
    actions: ["Add to-do", "Write journal", "Draft from work history"],
    filters: ["All tags", "All records", "All scopes", "All kinds"],
    tabs: ["Daily", "Weekly", "Monthly"],
    columns: ["To-do1", "In progress0", "Waiting0", "Done0"],
    empty: ["Nothing in progress.", "Nothing waiting.", "Nothing done yet."],
    badges: ["Organization", "Fact"],
    notes: "Journal",
    edit: ["Edit", "Delete"],
  },
  brief: {
    headings: ["To-do", "Suggestions"],
    source: "Reminder",
    buttons: ["Add", "Archive", "Done"],
    labels: ["Archive Water plants", "Mark Water plants done"],
  },
  notices: {
    group: "Gmail notification group",
    count: "1 notification",
    card: "Gmail notification",
    sender: "Sender unknown",
    relation: "New mail",
    todo: "Add to-do",
  },
  inbox: {
    heading: ["Inbox", "Mentions, mail and comments, gathered by platform."],
    search: "Search notifications",
    count: "0 notifications",
    empty: ["No collection accounts yet", "Connect an account in collection settings."],
  },
};

const korean = {
  journal: {
    title: "일지·투두",
    actions: ["할 일 추가", "일지 작성", "작업 기록으로 초안"],
    filters: ["모든 태그", "전체 기록", "모든 범위", "모든 분류"],
    tabs: ["일간", "주간", "월간"],
    columns: ["할 일1", "진행 중0", "대기0", "완료0"],
    empty: ["진행 중 항목이 없어요.", "대기 항목이 없어요.", "완료 항목이 없어요."],
    badges: ["조직", "사실"],
    notes: "일지",
    edit: ["수정", "삭제"],
  },
  brief: {
    headings: ["할 일", "제안"],
    source: "리마인더",
    buttons: ["추가", "보관", "완료"],
    labels: ["Water plants 보관", "Water plants 완료"],
  },
  notices: {
    group: "Gmail 알림 묶음",
    count: "1개",
    card: "Gmail 알림",
    sender: "보낸 사람 확인 안 됨",
    relation: "새 메일",
    todo: "할 일 추가",
  },
  inbox: {
    heading: ["알림함", "멘션, 메일, 댓글을 플랫폼별로 모았어요."],
    search: "알림 검색",
    count: "0개",
    empty: ["아직 수집 계정이 없어요", "수집 설정에서 계정을 연결해 주세요."],
  },
};

for (const [language, words] of [
  ["en", english],
  ["ko", korean],
] as const) {
  test(`Today, journal and inbox screens speak the display language (${language})`, async (t) => {
    const view = await screens(t, language);
    const doc = view.doc;
    await waitFor(() => doc.querySelector("#journal .journal-board"), "journal board");
    const text = (selector: string) =>
      [...doc.querySelectorAll(selector)].map((node) => node.textContent?.trim() ?? "");
    const labels = (selector: string) =>
      [...doc.querySelectorAll(selector)].map((node) => node.getAttribute("aria-label") ?? "");
    assert.deepEqual(
      {
        title: text("#journal h2")[0],
        actions: text("#journal .tool-controls:not(.journal-filters) > button"),
        filters: text("#journal .journal-filters > button").slice(1),
        tabs: text("#journal [role=tab]"),
        columns: text("#journal .journal-column h3"),
        empty: text("#journal .journal-empty"),
        badges: text("#journal .journal-column .status-badge"),
        notes: text("#journal .journal-notes h3")[0],
        edit: text("#journal .journal-column .journal-entry-actions button"),
      },
      words.journal,
    );
    assert.deepEqual(
      {
        headings: text("#brief h3"),
        source: text("#brief .brief-label")[0],
        buttons: text("#brief header button, #brief .brief-actions button"),
        labels: labels("#brief .brief-actions button"),
      },
      words.brief,
    );
    assert.deepEqual(
      {
        group: labels("#notices section")[0],
        count: text("#notices .notice-platform-heading > span").at(-1),
        card: labels("#notices article")[0],
        sender: text("#notices .notice-chat-context strong")[0],
        relation: text("#notices .notice-relation")[0],
        todo: text("#notices footer button")[0],
      },
      words.notices,
    );
    assert.deepEqual(
      {
        heading: text("#inbox .inbox-heading h2, #inbox .inbox-heading p"),
        search: labels("#inbox input")[0],
        count: text("#inbox .tool-controls > span")[0],
        empty: text("#inbox .inbox-empty h3, #inbox .inbox-empty p"),
      },
      words.inbox,
    );
  });
}
