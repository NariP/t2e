import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cleanEarlyDashes,
  evidenceBadge,
  parseEarlyAnswer,
  planLabel,
} from "../src/lib/early-answer.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

const fenced = (heading: string, payload: object) =>
  `${heading}\n\`\`\`t2e-early-answer\n${JSON.stringify(payload)}\n\`\`\``;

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

  it("parses structured t2e-early-answer JSON block with lead, items, plan, evidence, and caveats", () => {
    const payload = {
      task: "파로: 못 올라간 광고 목록",
      lead: "지시서에 예산과 기존 테스트 종료 기준이 빠져 있어요.",
      items: [
        { label: "DB 기록 기준", detail: "원본 하루 6,000, 관찰 4,000" },
        { label: "여성 세트", detail: "하루 예산 14,000, 진행 중 테스트 없음" },
      ],
      plan: "부족한 값을 확인한 뒤 수동 업로드 자료를 다시 뽑아요.",
      confidence: "직접 확인",
      basis: "운영 DB 읽기 전용 조회",
      caveats: ["메타 실시간 상태는 미조회"],
    };
    const raw = `먼저 답 · 파로: 못 올라간 광고 목록\n\`\`\`t2e-early-answer\n${JSON.stringify(payload)}\n\`\`\``;
    const parsed = parseEarlyAnswer(raw);
    assert.ok(parsed);
    assert.equal(parsed.task, "파로: 못 올라간 광고 목록");
    assert.equal(parsed.intro, "지시서에 예산과 기존 테스트 종료 기준이 빠져 있어요.");
    assert.equal(parsed.items.length, 2);
    assert.deepEqual(parsed.items[0], {
      index: "1",
      label: "DB 기록 기준",
      description: "원본 하루 6,000, 관찰 4,000",
    });
    assert.deepEqual(parsed.items[1], {
      index: "2",
      label: "여성 세트",
      description: "하루 예산 14,000, 진행 중 테스트 없음",
    });
    assert.equal(parsed.plan, "부족한 값을 확인한 뒤 수동 업로드 자료를 다시 뽑아요.");
    assert.equal(parsed.confidence, "직접 확인");
    assert.equal(parsed.basis, "운영 DB 읽기 전용 조회");
    assert.deepEqual(parsed.caveats, ["메타 실시간 상태는 미조회"]);
  });

  it("splits legacy prose wall-of-text label-colon sentences into structured items", () => {
    const raw =
      "먼저 답 · 파로: 못 올라간 광고 목록과 수동 업로드 자료 뽑기(조회만)\n" +
      "맞습니다. 지금 지시서는 광고를 꺼짐으로 만드는 것까지만 있고 예산·기간·기존 테스트 종료·원본이 빠져 있습니다. " +
      "DB 기록 기준: 설정은 기본값과 같음(원본 하루 6,000·관찰 4,000). " +
      "여성 세트: 하루 예산 14,000, 진행 중 테스트 없음. " +
      "짝사랑 세트: 예산 20,000, 원본 테스트C. " +
      "남성 세트: 예산 16,000, 사용자 확인 필요.\n" +
      "근거: 직접 확인 · 운영 DB 읽기 전용 조회이며 메타 실시간 상태가 아닌 기록입니다.";
    const parsed = parseEarlyAnswer(raw);
    assert.ok(parsed);
    assert.equal(
      parsed.intro,
      "맞습니다. 지금 지시서는 광고를 꺼짐으로 만드는 것까지만 있고 예산·기간·기존 테스트 종료·원본이 빠져 있습니다.",
    );
    assert.deepEqual(
      parsed.items.map((item) => item.label),
      ["DB 기록 기준", "여성 세트", "짝사랑 세트", "남성 세트"],
    );
    assert.equal(parsed.confidence, "직접 확인");
    assert.equal(parsed.basis, "운영 DB 읽기 전용 조회이며 메타 실시간 상태가 아닌 기록입니다.");
  });

  it("recognises the card by its fenced block whatever language heads it", () => {
    const payload = { task: "Bridge", lead: "Lead.", confidence: "direct", basis: "log" };
    for (const heading of ["Early answer · Bridge", "먼저 답 · Bridge"]) {
      const parsed = parseEarlyAnswer(fenced(heading, payload));
      assert.ok(parsed, heading);
      assert.equal(parsed.task, "Bridge");
      assert.equal(parsed.intro, "Lead.");
      assert.equal(parsed.confidence, "direct");
    }
    assert.equal(
      parseEarlyAnswer(fenced("Early answer · Bridge", payload).replace("\n", "\n\n")),
      null,
    );
    assert.equal(
      parseEarlyAnswer("Early answer · Bridge\nThe branch was made by account-b."),
      null,
    );
  });

  it("returns null for normal assistant messages", () => {
    assert.equal(parseEarlyAnswer("일반 응답입니다."), null);
    assert.equal(cleanEarlyDashes("하나 — 둘 -- 셋"), "하나 - 둘 - 셋");
  });
});

it("an early answer's remaining checks", () => {
  const run = (t: Text) => {
    const block = (planKind: string) =>
      parseEarlyAnswer(
        `먼저 답 · Task\n\`\`\`t2e-early-answer\n${JSON.stringify({ lead: "Lead", plan: "Do it", planKind })}\n\`\`\``,
      );
    const remaining = block("remaining");
    const plain = block("fix");
    return [remaining && planLabel(t, remaining), plain && planLabel(t, plain)];
  };
  assert.deepEqual(run(textFor("ko")), ["남은 확인", undefined]);
  assert.deepEqual(run(textFor("en")), ["Still to check", undefined]);
});

it("an early answer's evidence badge, from the code and from stored Korean words", () => {
  const run = (t: Text) =>
    ["direct", "inferred", "직접 확인", "추정", "Hunch"].map((confidence) => {
      const answer = parseEarlyAnswer(
        `Early answer · Task\n\`\`\`t2e-early-answer\n${JSON.stringify({ lead: "Lead", confidence })}\n\`\`\``,
      );
      return answer && evidenceBadge(t, answer);
    });
  assert.deepEqual(run(textFor("ko")), [
    { label: "직접 확인", isDirect: true },
    { label: "추정", isDirect: false },
    { label: "직접 확인", isDirect: true },
    { label: "추정", isDirect: false },
    { label: "Hunch", isDirect: false },
  ]);
  assert.deepEqual(run(textFor("en")), [
    { label: "Checked directly", isDirect: true },
    { label: "Inferred", isDirect: false },
    { label: "Checked directly", isDirect: true },
    { label: "Inferred", isDirect: false },
    { label: "Hunch", isDirect: false },
  ]);
});
