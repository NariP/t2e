import assert from "node:assert/strict";
import { test } from "node:test";
import { decisionQuestions, formatDecisionAnswer } from "../src/lib/decision-format.ts";

test("decisionQuestions falls back to prompt and choices when live questions are empty", () => {
  assert.deepEqual(
    decisionQuestions({
      id: "d-1",
      kind: "question",
      prompt: "Which day?",
      choices: ["Thursday", "Friday"],
      questions: [],
    }),
    [
      {
        id: "d-1",
        question: "Which day?",
        options: [{ label: "Thursday" }, { label: "Friday" }],
      },
    ],
  );
  assert.equal(
    decisionQuestions({
      id: "d-2",
      kind: "approval",
      prompt: "Run build",
      choices: ["approve", "deny"],
      questions: [],
    }),
    undefined,
  );
});

test("decisionQuestions preserves per-question headers and options without setting id", () => {
  const result = decisionQuestions({
    id: "d-3",
    kind: "question",
    prompt: "Target env?\nRun tests?",
    choices: [],
    questions: [
      {
        header: "Target",
        question: "Target env?",
        options: [
          { label: "Staging", description: "Deploy to staging" },
          { label: "Prod", description: "Deploy to prod" },
        ],
      },
      {
        header: "Checks",
        question: "Run tests?",
        options: ["Yes", "Skip"],
      },
    ],
  });
  assert.deepEqual(result, [
    {
      header: "Target",
      question: "Target env?",
      options: [
        { label: "Staging", description: "Deploy to staging" },
        { label: "Prod", description: "Deploy to prod" },
      ],
    },
    {
      header: "Checks",
      question: "Run tests?",
      options: [{ label: "Yes" }, { label: "Skip" }],
    },
  ]);
  assert.ok(result?.every((q) => !("id" in q)));
});

test("formatDecisionAnswer formats deny, single value, and multi-question JSON", () => {
  assert.equal(formatDecisionAnswer(false, { q1: "Yes" }), "deny");
  assert.equal(formatDecisionAnswer(true, {}), "approve");
  assert.equal(formatDecisionAnswer(true, { "d-1": "Friday" }), "Friday");
  assert.equal(formatDecisionAnswer(true, { "d-1": ["A", "B"] }), "A, B");
  assert.equal(
    formatDecisionAnswer(true, { "Target env?": "Line 1\nLine 2", "Run tests?": "Yes" }),
    JSON.stringify({ "Target env?": "Line 1\nLine 2", "Run tests?": "Yes" }),
  );
});
