import assert from "node:assert/strict";
import test from "node:test";
import { questionParts } from "../src/lib/question-format.ts";
test("a one-paragraph approval request is split into the ask and its notes", () => {
  const parts = questionParts(
    "새 토큰이 검사를 통과했습니다(그림·영상 모두 성공, 기존 토큰은 거절. 읽기도 정상). 운영 서버의 토큰을 새 것으로 바꿀까요? 바꾸는 것은 한 줄(버전 11→12)이고, 서버를 재시작해 몇 초 끊깁니다. 되돌리기: 버전 11을 다시 지정하고 재시작(기존 토큰은 지우지 않음). 승인하시면 이어서 새 광고 7개를 꺼진 상태로 만듭니다.",
  );
  assert.deepEqual(parts.ask, ["운영 서버의 토큰을 새 것으로 바꿀까요?"]);
  assert.equal(parts.notes.length, 4);
  assert.equal(
    parts.notes[0]?.text,
    "새 토큰이 검사를 통과했습니다(그림·영상 모두 성공, 기존 토큰은 거절. 읽기도 정상).",
  );
  assert.deepEqual(parts.notes[2], {
    label: "되돌리기",
    text: "버전 11을 다시 지정하고 재시작(기존 토큰은 지우지 않음).",
  });
});
test("a short question stays as it is, and text without a question uses its first sentence", () => {
  assert.deepEqual(questionParts("어느 브랜치에 올릴까요?"), {
    ask: ["어느 브랜치에 올릴까요?"],
    notes: [],
  });
  assert.deepEqual(questionParts("배포를 시작합니다. 5분쯤 걸립니다."), {
    ask: ["배포를 시작합니다."],
    notes: [{ text: "5분쯤 걸립니다." }],
  });
});
