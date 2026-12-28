import assert from "node:assert/strict";
import test from "node:test";
import { modelLabel, tierLabel, tiers } from "../src/lib/model-tiers.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

test("Gemini slugs drop the effort suffix (effort is shown separately)", () => {
  assert.equal(modelLabel("gemini-4-neon-medium"), "Gemini 4 Neon");
  assert.equal(modelLabel("gemini-4-neon"), "Gemini 4 Neon");
  assert.equal(modelLabel("claude-fable-5-2"), "Fable 5.2");
});

test("model tiers and the default model", () => {
  const run = (t: Text) => [
    tiers(t).map((tier) => `${tier.label}: ${tier.use}`),
    tierLabel(t, "review"),
    modelLabel("", t),
    modelLabel("default", t),
    modelLabel("claude-opus-5-5", t),
  ];
  assert.deepEqual(run(textFor("ko")), [
    [
      "지휘: 봇 대화 — 알아듣고, 나누고, 맡길 곳 정하고, 결과 판단",
      "설계: 구조 잡기 · 원인 분석 · 계획 → 인계 문서",
      "점검: 설계를 실행 전에 독립적으로 점검",
      "실행: 정해진 계획대로 고치기 · 작고 분명한 일",
      "가벼움: 알림 거르기 · 보고 문장 · 이름 짓기",
      "윤문: 글 다듬기 — 뜻은 그대로 두고 문장만 고치기",
    ],
    "점검",
    "기본 모델",
    "기본 모델",
    "Opus 5.5",
  ]);
  assert.deepEqual(run(textFor("en")), [
    [
      "Lead: Bot chat — understand, split up, choose who takes it, judge the result",
      "Design: Structure · root cause · plan → handoff document",
      "Review: Review the design independently before it runs",
      "Build: Change things to the agreed plan · small, clear tasks",
      "Light: Filter notifications · report sentences · naming",
      "Polish: Polish writing — keep the meaning, fix only the sentences",
    ],
    "Review",
    "Default model",
    "Default model",
    "Opus 5.5",
  ]);
});
