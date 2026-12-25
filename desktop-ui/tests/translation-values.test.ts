import assert from "node:assert/strict";
import { test } from "node:test";
import { textFor } from "../src/lib/translation.ts";

test("a translated sentence takes its changing parts as named values, in either language", () => {
  const [en, ko] = [textFor("en"), textFor("ko")];
  const waiting = ["{count} results waiting", "기다리는 결과 {count}개"] as const;
  assert.equal(en(...waiting, { count: 3 }), "3 results waiting");
  assert.equal(ko(...waiting, { count: 3 }), "기다리는 결과 3개");
  assert.equal(en("Save", "저장"), "Save");
  assert.equal(ko("Save", "저장"), "저장");
  assert.equal(
    ko("Turn off “{name}”?", "‘{name}’ 예약을 끌까요?", { name: "아침 {count}", count: 1 }),
    "‘아침 {count}’ 예약을 끌까요?",
  );
  assert.equal(en("{missing} stays", "{missing} 그대로", {}), "{missing} stays");
});
