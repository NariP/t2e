import assert from "node:assert/strict";
import test from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";
import { draftRows } from "../src/lib/addon-draft.ts";

const flow = [
  {
    id: "loop",
    repeat: { while: { left: "{{loop.i}}", op: "lt", right: 3 }, max: 10 },
    steps: [
      { id: "x", ask: "숫자를 입력해 주세요", type: "number" },
      { id: "add", code: { language: "node", source: "export default (v) => v" } },
    ],
  },
  {
    id: "size",
    if: { left: "{{steps.loop.sum}}", op: "gt", right: 10 },
    // biome-ignore lint/suspicious/noThenProperty: 저장 형식의 갈래 이름이다
    then: [{ id: "big", do: "generate" }],
    else: [{ id: "small", do: "generate" }],
  },
];

test("the save card lists nested steps in order and keeps their code to read", () => {
  const rows = draftRows({ manifest: { steps: flow }, files: {} } as never);
  assert.deepEqual(
    rows.map((row) => `${row.label} ${row.value}`),
    [
      "1단계 loop · i < 3 동안 반복 (최대 10번)",
      "1-1단계 x · 물어보기: 숫자를 입력해 주세요",
      "1-2단계 add · 코드 (node)",
      "2단계 size · loop.sum > 10 이면",
      "2-1단계 big · generate",
      "2-아니면-1단계 small · generate",
    ],
  );
  assert.equal(rows[2]?.code, "export default (v) => v");
});

const run = {
  id: "run",
  title: "평균",
  state: "ask",
  step: "x",
  completed: 2,
  total: 3,
  count: 0,
  itemsTotal: 0,
  auto: false,
  canToggle: true,
  test: false,
  risks: [],
  items: [],
  approvals: [],
  rounds: [{ id: "loop", round: 2, max: 10 }],
  question: { key: "x#2", text: "숫자를 입력해 주세요", type: "number", choices: [] },
  steps: [],
};

test("a question is answered on the card for the round on screen", async (t) => {
  const asked: Record<string, unknown>[] = [];
  const view = await renderComponent(t, {
    setup: 'import { WorkflowCard } from "./components/chat-blocks/workflow";',
    component: '<WorkflowCard id="run" thread="t" projectId="p" canExecute />',
    async invoke(command: string, args: { request: Record<string, unknown> }) {
      if (command !== "workflow_card") return null;
      if (args.request.action !== "status") asked.push(args.request);
      return asked.length ? { ...run, state: "running", question: null } : run;
    },
  });
  const input = await view.find(() => view.doc.querySelector("form input"), "question");
  assert.match(view.doc.body.textContent, /loop 2\/10번째/u);
  const send = view.doc.querySelector('form button[type="submit"]');
  assert.equal(send.disabled, true);
  const { HTMLInputElement, Event } = view.doc.defaultView;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "4");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await view.find(() => !send.disabled, "ready to send");
  send.click();
  await view.find(() => asked.length, "answer");
  assert.deepEqual({ ...asked[0] }, { action: "reply", key: "x#2", value: "4", runId: "run" });
  await view.find(() => !view.doc.querySelector("form"), "question closed");
});
