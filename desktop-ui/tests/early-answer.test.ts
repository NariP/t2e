import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanEarlyDashes, parseEarlyAnswer } from "../src/lib/early-answer.ts";

describe("early-answer parser", () => {
  it("parses structured numbered items, modification plan, and direct evidence", () => {
    const raw =
      "먼저 답 · rust-horror-engine EP01 엔진 구현 원인 5건: " +
      "1) 효과음 기계음 = mix_audio.py:26-36 절차 합성음 -- 고정 파형. " +
      "2) 반복 지루함 = 카메라 프리셋 5개뿐 — 대체 컷 렌더. " +
      "수정 계획: v5 별도 버전에서 효과음 교체와 변형. " +
      "근거: 직접 확인 · 직접 작성한 v4 진단 문서 -- 코드 줄 측정";
    const parsed = parseEarlyAnswer(raw);
    assert.ok(parsed);
    assert.equal(parsed.task, "rust-horror-engine EP01 엔진 구현 원인 5건");
    assert.equal(parsed.items.length, 2);
    assert.equal(parsed.items[0].index, "1");
    assert.equal(parsed.items[0].label, "효과음 기계음");
    assert.equal(parsed.items[0].description, "mix_audio.py:26-36 절차 합성음 - 고정 파형.");
    assert.equal(parsed.items[1].label, "반복 지루함");
    assert.equal(parsed.items[1].description, "카메라 프리셋 5개뿐 - 대체 컷 렌더.");
    assert.equal(parsed.plan, "v5 별도 버전에서 효과음 교체와 변형.");
    assert.equal(parsed.confidence, "직접 확인");
    assert.equal(parsed.basis, "직접 작성한 v4 진단 문서 - 코드 줄 측정");
  });

  it("parses newline-separated backend format with inferred evidence", () => {
    const raw =
      "먼저 답 · Bridge\nThe branch was made by account-b.\n근거: 추정 · author of commit";
    const parsed = parseEarlyAnswer(raw);
    assert.ok(parsed);
    assert.equal(parsed.task, "Bridge");
    assert.equal(parsed.intro, "The branch was made by account-b.");
    assert.equal(parsed.items.length, 0);
    assert.equal(parsed.confidence, "추정");
    assert.equal(parsed.basis, "author of commit");
  });

  it("returns null for normal assistant messages", () => {
    assert.equal(parseEarlyAnswer("일반 응답입니다."), null);
    assert.equal(cleanEarlyDashes("하나 — 둘 -- 셋"), "하나 - 둘 - 셋");
  });
});
