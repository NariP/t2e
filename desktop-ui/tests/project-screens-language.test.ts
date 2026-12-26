import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

type Language = "en" | "ko";
type Words = { text: string[]; labels?: string[]; labelStarts?: string[] };
type Case = {
  name: string;
  setup: string;
  component: string;
  invoke?: (command: string, args: Record<string, unknown>) => unknown;
  en: Words;
  ko: Words;
};

const memories = JSON.stringify([
  {
    id: "m1",
    kind: "note",
    title: "Rule",
    content: "Use pnpm",
    updatedAt: 0,
    sourceSession: "s1",
  },
  { id: "m2", kind: "run", title: "Run", content: "Done", updatedAt: 0 },
]);

const rows = JSON.stringify([
  {
    id: "s1",
    projectId: "p1",
    title: "Fix login",
    provider: "claude",
    kind: "chat",
    status: "queued",
    archived: false,
    queued: true,
  },
  {
    id: "s2",
    projectId: "p1",
    title: "Docs",
    provider: "codex",
    kind: "bot-task",
    botId: "b1",
    status: "completed",
    archived: false,
    queued: false,
  },
]);

const cases: Case[] = [
  {
    name: "project output list",
    setup: 'import { ProjectArtifacts } from "./components/project-artifacts";',
    component: '<ProjectArtifacts projectId="p1" />',
    invoke: (command) => (command === "project_artifacts" ? [] : null),
    en: {
      text: ["Today's output", "Refresh", "No output for this date."],
      labelStarts: ["Output date: "],
    },
    ko: {
      text: ["오늘의 결과물", "새로고침", "이 날짜의 결과물이 없습니다."],
      labelStarts: ["결과물 날짜: "],
    },
  },
  {
    name: "project changes tab",
    setup: 'import { ProjectDiffTab } from "./components/project-tabs";',
    component:
      '<><ProjectDiffTab diff={{ status: "", diff: "", git: true }} onRefresh={() => {}} /><ProjectDiffTab diff={null} onRefresh={() => {}} /></>',
    en: {
      text: [
        "Changes in the current folder · Includes changes made before the task.",
        "Refresh",
        "No changed files",
        "New file contents aren't in the Git diff yet.",
        "Loading changes…",
      ],
    },
    ko: {
      text: [
        "현재 폴더의 변경 사항 · 작업 전 변경도 포함됩니다.",
        "새로고침",
        "변경 파일 없음",
        "새 파일의 내용은 아직 Git diff에 포함되지 않습니다.",
        "변경 내용을 불러오는 중…",
      ],
    },
  },
  {
    name: "project memory tab",
    setup: `import { ProjectMemoryTab, ProjectMemoryDialog } from "./components/project-tabs";
      const memories = ${memories};`,
    component: `<>
      <ProjectMemoryTab memories={memories} onEdit={() => {}} onDelete={() => {}} onSource={() => {}} />
      <ProjectMemoryTab memories={[]} onEdit={() => {}} onDelete={() => {}} onSource={() => {}} />
      <ProjectMemoryDialog memory={{ title: "", content: "" }} busy={false} error="" onChange={() => {}} onSave={() => {}} />
    </>`,
    en: {
      text: [
        "The pinned memory and the 4 most recent tasks go to the next run. Up to 16,000 characters.",
        "Add memory",
        "No saved memory. Results are recorded automatically when a task finishes.",
        "Pinned memory",
        "Task record",
        "Edit and pin",
        "Edit",
        "Delete",
        "Original chat",
        "Project memory",
        "Write the rules or decisions to pass to the next Claude or Codex task.",
        "Title",
        "Contents",
        "Save",
      ],
    },
    ko: {
      text: [
        "고정 메모리와 최근 작업 4건을 다음 실행에 전달합니다. 최대 16,000자.",
        "메모리 추가",
        "저장된 메모리가 없습니다. 작업이 완료되면 결과가 자동 기록됩니다.",
        "고정 메모리",
        "작업 기록",
        "수정 후 고정",
        "수정",
        "삭제",
        "원본 대화",
        "프로젝트 메모리",
        "다음 Claude·Codex 작업에 전달할 규칙이나 결정사항을 적으세요.",
        "제목",
        "내용",
        "저장",
      ],
    },
  },
  {
    name: "project list item",
    setup: `import { ProjectNavItem } from "./components/project-nav-item";
      import { NavSessionRow } from "./components/project-nav-row";
      const rows = ${rows};
      const many = [1, 2, 3, 4, 5].map((n) => ({ ...rows[1], id: "x" + n, title: "Task " + n }));
      const project = { id: "p1", name: "Shop", org: "personal", path: "/a/shop" };
      const row = (s) => <NavSessionRow key={s.id} row={s} current={false} archivedMode checked={false}
        eligible deleting={false} onOpen={() => {}} onError={() => {}} onSelect={() => {}} />;
      const item = (props) => <ProjectNavItem project={project} showAll={false} canFold archived={false}
        onOpen={() => {}} onOpenProject={() => {}} onToggle={() => {}} onRemove={() => {}} row={row} {...props} />;`,
    component: `<>
      {item({ sessions: rows })}
      {item({ sessions: many })}
      {item({ sessions: [] })}
      {item({ sessions: [], archived: true })}
    </>`,
    en: {
      text: ["Show more", "Start a new chat", "No archived chats", "Choose Fix login for deletion"],
      labels: [
        "New chat in Shop",
        "Remove project Shop",
        "Show more Shop chats",
        "Waiting to run",
        "Archive Docs",
        "Bot's task",
      ],
    },
    ko: {
      text: ["더 보기", "새 대화를 시작하세요", "보관한 대화 없음", "Fix login 삭제 선택"],
      labels: [
        "Shop 새 대화",
        "Shop 프로젝트 제거",
        "Shop 대화 더 보기",
        "실행 대기",
        "Docs 보관",
        "봇 봇의 작업",
      ],
    },
  },
  {
    name: "project creation card",
    setup: 'import { ProjectCreationCard } from "./components/project-folders";',
    component:
      '<ProjectCreationCard decision="d1" title="New project" onAnswer={async () => {}} />',
    invoke: (command) =>
      command === "workspace_project_folder"
        ? {
            bot: true,
            stamp: "1",
            target: "/a/new",
            parent: "/a",
            names: ["notes.md"],
            count: 1,
            bytes: 10,
            org: "Personal",
          }
        : null,
    en: {
      text: [
        "Organization · Personal",
        "Adds it to the projects this bot can work on.",
        "Location · /a/new",
        "Change location",
        "notes.md · 1 file",
        "Move the files now too",
        "Deny",
        "Allow once",
      ],
    },
    ko: {
      text: [
        "조직 · Personal",
        "이 봇이 작업할 수 있는 프로젝트에 추가해요.",
        "만들 위치 · /a/new",
        "위치 변경",
        "notes.md · 파일 1개",
        "지금 파일도 옮기기",
        "거절",
        "이번만 허용",
      ],
    },
  },
  {
    name: "project creation approval",
    setup: 'import { ApprovalCard } from "./components/approval-card";',
    component:
      '<ApprovalCard approval={{ id: "d2", kind: "approval", purpose: "createProject", title: "Create work project · Film", details: "" }} onAnswer={async () => {}} />',
    invoke: (command) =>
      command === "workspace_project_folder"
        ? {
            bot: false,
            stamp: "1",
            target: "/a/film",
            parent: "/a",
            names: [],
            count: 0,
            bytes: 0,
            org: "Personal",
          }
        : null,
    en: { text: ["Create work project · Film", "Location · /a/film", "Change location"] },
    ko: { text: ["Create work project · Film", "만들 위치 · /a/film", "위치 변경"] },
  },
  {
    name: "project creation approval stored before its purpose code",
    setup: 'import { ApprovalCard } from "./components/approval-card";',
    component:
      '<ApprovalCard approval={{ id: "d3", kind: "approval", title: "작업용 프로젝트 만들기 · Film", details: "" }} onAnswer={async () => {}} />',
    invoke: (command) =>
      command === "workspace_project_folder"
        ? {
            bot: false,
            stamp: "1",
            target: "/a/film",
            parent: "/a",
            names: [],
            count: 0,
            bytes: 0,
            org: "Personal",
          }
        : null,
    en: { text: ["작업용 프로젝트 만들기 · Film", "Location · /a/film", "Change location"] },
    ko: { text: ["작업용 프로젝트 만들기 · Film", "만들 위치 · /a/film", "위치 변경"] },
  },
  {
    name: "project screen wording",
    setup: `import { useText } from "./features/organizations/language";
      import { paneText } from "./components/project-desk-text";
      import { deleteQuestion } from "./components/project-navigator-text";
      import { describeSetting, engineStatus } from "./components/project-workspace-text";
      function Words() {
        const t = useText();
        const pane = paneText(t, "Shop", 0);
        return <ul>
          {[pane.move, pane.close, pane.resize, pane.empty, deleteQuestion(t, 1), deleteQuestion(t, 3),
            describeSetting({ event: "context", injectedChars: 120 }, t),
            describeSetting({ model: "opus", effort: "default" }, t),
            engineStatus(undefined, "", t), engineStatus({ subscription: true }, "", t),
            engineStatus({ installed: false }, "", t)].map((w) => <li key={w}>{w}</li>)}
        </ul>;
      }`,
    component: "<Words />",
    en: {
      text: [
        "Move Shop panel",
        "Close Shop panel",
        "Resize panel 1",
        "Choose a project from the list on the left.",
        "Delete 1 chosen chat from T2E?",
        "Delete 3 chosen chats from T2E?",
        "Passed 120 characters of project memory",
        "opus · Runner's default effort",
        "Checking",
        "Subscription connected",
        "Install CLI",
      ],
    },
    ko: {
      text: [
        "Shop 패널 이동",
        "Shop 패널 닫기",
        "패널 1 너비 조절",
        "왼쪽 목록에서 프로젝트를 선택해 주세요.",
        "선택한 대화 1개를 티투이에서 삭제할까요?",
        "선택한 대화 3개를 티투이에서 삭제할까요?",
        "프로젝트 기억 120자 전달",
        "opus · 에포트 실행기 기본값",
        "확인 중",
        "구독 연결",
        "설치 필요",
      ],
    },
  },
];

async function render(t: TestContext, item: Case, language: Language) {
  const view = await renderComponent(t, {
    setup: item.setup,
    component: item.component,
    invoke: item.invoke ?? (() => null),
    language,
  });
  const words = item[language];
  const body = () => view.doc.body.textContent ?? "";
  await view.find(() => words.text.every((word) => body().includes(word)), item.name);
  return { view, body: body(), words };
}

for (const item of cases)
  for (const language of ["en", "ko"] as const)
    test(`the ${item.name} speaks the display language (${language})`, async (t) => {
      const { view, body, words } = await render(t, item, language);
      for (const word of words.text) assert.ok(body.includes(word), word);
      const labels = [...view.doc.querySelectorAll("[aria-label]")].map((node) =>
        node.getAttribute("aria-label"),
      );
      for (const label of words.labels ?? []) assert.ok(labels.includes(label), label);
      for (const start of words.labelStarts ?? [])
        assert.ok(
          labels.some((label) => label?.startsWith(start)),
          start,
        );
    });
