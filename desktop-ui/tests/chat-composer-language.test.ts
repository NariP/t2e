import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

type Language = "en" | "ko";
type Words = { text: string[]; labels?: string[] };
type Case = {
  name: string;
  setup: string;
  component: string;
  invoke?: (command: string, args: Record<string, unknown>) => unknown;
  open?: Record<Language, string>;
  en: Words;
  ko: Words;
};

const session = JSON.stringify({
  id: "s",
  projectId: "p",
  followUps: [
    {
      message: { id: "m1", role: "user", text: "hello", attachments: [] },
      immediate: false,
      state: "pending",
    },
    {
      message: { id: "m2", role: "user", text: "again", attachments: [] },
      immediate: false,
      state: "failed",
    },
  ],
});

const cases: Case[] = [
  {
    name: "waiting messages",
    setup: `import { FollowupControls, FollowupList } from "./components/followup-controls";
      const session = ${session};`,
    component: `<section>
        <FollowupControls disabled={false} />
        <FollowupList session={session} canExecute />
      </section>`,
    en: {
      text: ["Waiting", "Edit", "Delete", "Apply now", "Send failed"],
      labels: [
        "Send follow-up message",
        "Send next turn",
        "Waiting message",
        "Send again",
        "Remove from list",
      ],
    },
    ko: {
      text: ["대기 중", "수정", "삭제", "지금 반영", "전송 실패"],
      labels: [
        "추가 메시지 전송",
        "다음 차례에 보내기",
        "대기 메시지",
        "다시 보내기",
        "목록에서 삭제",
      ],
    },
  },
  {
    name: "composer tools menu",
    setup: 'import { ComposerTools } from "./components/composer-tools";',
    component: "<ComposerTools onAttach={() => {}} />",
    invoke: () => [],
    open: { en: "More menu", ko: "추가 메뉴" },
    en: {
      text: ["Attach files", "Deployment dashboard", "Output", "Creation status", "Cross-review"],
    },
    ko: { text: ["파일 첨부", "배포 대시보드", "결과물", "생성 현황", "상호 리뷰"] },
  },
  {
    name: "answer feedback",
    setup: `import { MessageFeedback } from "./components/message-feedback";
      import { AttachmentChip } from "./components/composer-attachments";`,
    component: `<section>
        <MessageFeedback sessionId="s" messageId="m" text="hi" onUpdate={() => {}} />
        <AttachmentChip name="a.txt" remove={() => {}} />
      </section>`,
    en: { text: [], labels: ["Rate answer", "Copy answer", "Remove attachment a.txt"] },
    ko: { text: [], labels: ["답변 평가", "답변 복사", "a.txt 첨부 제거"] },
  },
  {
    name: "confirmation card",
    setup: 'import { ChatConfirm } from "./components/chat-blocks/confirm";',
    component: '<ChatConfirm ticket="k" canExecute />',
    invoke: (command) =>
      command === "ticket_review"
        ? {
            ticket: "k",
            kind: "mail",
            expires: 0,
            state: "cancelled",
            title: "",
            rows: [],
            confirmLabel: "Send",
            danger: false,
          }
        : null,
    en: { text: ["Canceled. Nothing was changed."], labels: ["Confirm task", "Targets"] },
    ko: { text: ["취소했어요. 아무것도 바꾸지 않았어요."], labels: ["작업 확인", "대상"] },
  },
  {
    name: "chat command panel",
    setup: 'import { SessionCommandPanel } from "./components/session-command-panel";',
    component: '<SessionCommandPanel scope="all:projects" command="compact" onOpen={() => {}} />',
    en: {
      text: [
        "Compact the chat",
        "No chats to choose yet. Start a chat in a project first.",
        "Asks the chosen chat's runner to compact its context. A short chat may not be compacted.",
      ],
    },
    ko: {
      text: [
        "대화 압축",
        "아직 선택할 대화가 없어요. 프로젝트에서 대화를 시작한 뒤 사용해 주세요.",
        "선택한 대화의 실행기에 컨텍스트 압축을 요청합니다. 대화가 짧으면 압축되지 않을 수 있어요.",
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
  if (item.open)
    await view.user.click(view.screen.getByRole("button", { name: item.open[language] }));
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
    });

test("a saved reaction displays its polarity, on the message and pressed in the rating panel", async (t) => {
  const view = await renderComponent(t, {
    setup: `import { useState } from "react";
      import { MessageFeedback } from "./components/message-feedback";
      function Saved() {
        const [saved, setSaved] = useState(null);
        window.showSaved = setSaved;
        return saved && <MessageFeedback key={saved.keys.join()} sessionId="s" messageId="m" text="hi"
          onUpdate={() => {}} feedback={{ messageId: "m", note: "", excerpt: "hi", ...saved }} />;
      }`,
    component: "<Saved />",
    invoke: () => null,
    language: "en",
  });
  const w = view.doc.defaultView;
  const cases = [
    [["good"], true],
    [["sharp"], true],
    [["useful"], true],
    [["wrong"], false],
    [["long"], false],
    [["confusing"], false],
    [["numbers"], false],
    [["offtopic"], false],
    [["bad"], false],
    [["good", "long"], false],
  ] as const;
  for (const [keys, positive] of cases) {
    await w.flush(async () => w.showSaved({ keys, score: positive ? 1 : -1 }));
    const chips = view.doc.querySelectorAll(
      '.message-feedback-actions button[aria-label^="Remove"]',
    );
    assert.deepEqual(
      Array.from(chips, (b) => [b.textContent, b.getAttribute("title")]),
      [positive ? ["👍1", "Good"] : ["👎1", "Not good"]],
      `saved ${keys}`,
    );
    await view.user.click(view.screen.getByRole("button", { name: "Rate answer" }));
    const panel = view.screen.getByRole("dialog", { name: "Choose a rating" });
    assert.deepEqual(
      Array.from(panel.querySelectorAll("button[aria-pressed]"), (b) => [
        b.textContent,
        b.getAttribute("aria-label"),
        b.getAttribute("aria-pressed"),
      ]),
      [
        ["👍", "Good", String(positive)],
        ["👎", "Not good", String(!positive)],
      ],
      `rating panel for ${keys}`,
    );
    assert.equal(
      panel.querySelector("input")?.getAttribute("placeholder"),
      "How should it be fixed?",
    );
    const saveLook = () =>
      Array.from(panel.querySelectorAll("button:not([aria-pressed])"), (b) => [
        b.textContent,
        b.getAttribute("data-variant"),
      ]);
    assert.deepEqual(saveLook(), [["Save", "ghost"]]);
    await view.user.type(view.screen.getByPlaceholderText("How should it be fixed?"), "x");
    assert.deepEqual(saveLook(), [["Save", "secondary"]]);
  }
});
