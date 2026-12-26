import assert from "node:assert/strict";
import { test } from "node:test";
import { answerToolQuestion } from "../../integrations/agent-bridge/tool-question.ts";

const asked = {
  questionRequired: {
    question: "어느 조직의 커넥터를 쓸까요?",
    field: "org",
    choices: [
      { label: "Personal", value: "personal" },
      { label: "Company", value: "company" },
    ],
  },
};
const input = { connectorId: "c1", action: "list" };

function recorder(reply) {
  const asks = [];
  const calls = [];
  return {
    asks,
    calls,
    ask: async (...args) => {
      asks.push(args);
      return reply(args);
    },
    again: async (next) => {
      calls.push(next);
      return { result: { ok: true } };
    },
  };
}

test("a tool that needs a choice asks a question and calls once again with the chosen value", async () => {
  const r = recorder(([, , , questions]) => ({
    allow: true,
    answers: { [questions[0].question]: "Company" },
  }));
  const out = await answerToolQuestion(asked, input, r.ask, r.again);
  assert.equal(r.asks.length, 1);
  const [kind, , , questions] = r.asks[0];
  assert.equal(kind, "question");
  assert.deepEqual(questions, [
    {
      question: "어느 조직의 커넥터를 쓸까요?",
      multiSelect: false,
      options: [{ label: "Personal" }, { label: "Company" }],
    },
  ]);
  assert.deepEqual(r.calls, [{ connectorId: "c1", action: "list", org: "company" }]);
  assert.deepEqual(out, {
    result: { result: { ok: true } },
    input: { connectorId: "c1", action: "list", org: "company" },
  });
});

test("a declined or unanswered choice never calls the tool again", async () => {
  for (const reply of [{ allow: false }, { allow: true, answers: {} }]) {
    const r = recorder(() => reply);
    const out = await answerToolQuestion(asked, input, r.ask, r.again);
    assert.equal(r.calls.length, 0);
    assert.match(out.result.error, /did not choose/);
  }
});

test("a plain result passes through without a question", async () => {
  const r = recorder(() => ({ allow: true }));
  const out = await answerToolQuestion({ result: 1 }, input, r.ask, r.again);
  assert.deepEqual(out, { result: { result: 1 }, input });
  assert.equal(r.asks.length + r.calls.length, 0);
});
