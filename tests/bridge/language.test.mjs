import assert from "node:assert/strict";
import { test } from "node:test";
import { showIn, text } from "../../integrations/agent-bridge/language.ts";

test("text for a person is English until the app names another display language", (t) => {
  t.after(() => showIn(undefined));
  assert.equal(text("Changes app settings.", "앱 설정을 바꿔요"), "Changes app settings.");
  showIn("ko");
  assert.equal(text("Changes app settings.", "앱 설정을 바꿔요"), "앱 설정을 바꿔요");
  showIn("en");
  assert.equal(text("Changes app settings.", "앱 설정을 바꿔요"), "Changes app settings.");
  for (const unknown of [undefined, null, "", "ja", 3]) {
    showIn("ko");
    showIn(unknown);
    assert.equal(text("Deploys.", "배포해요"), "Deploys.");
  }
});

test("named values fill both languages and an unknown name is left as written", (t) => {
  t.after(() => showIn(undefined));
  const said = () => text("Script step: {reason}", "스크립트 단계: {reason}", { reason: "x" });
  assert.equal(said(), "Script step: x");
  showIn("ko");
  assert.equal(said(), "스크립트 단계: x");
  assert.equal(
    text("{count} left of {total}", "{total}개 중 {count}개 남음", { count: 2 }),
    "{total}개 중 2개 남음",
  );
});

test("a pack reorders values and falls back to English until reset", (t) => {
  t.after(() => showIn(undefined));
  showIn("en", { "{a} then {b}": "{b} / {a}" });
  assert.equal(text("{a} then {b}", "{a} 다음 {b}", { a: 1, b: 2 }), "2 / 1");
  assert.equal(text("Missing", "없음"), "Missing");
  showIn("en");
  assert.equal(text("{a} then {b}", "{a} 다음 {b}", { a: 1, b: 2 }), "1 then 2");
});
