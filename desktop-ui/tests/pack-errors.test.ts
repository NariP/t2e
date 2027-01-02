import assert from "node:assert/strict";
import test from "node:test";
import { errorText, setDisplayLanguage } from "../src/lib/error-text.ts";

test("a core error in the language of the pack is shown while raw and technical text is held back", () => {
  setDisplayLanguage("en", { code: "ja", name: "Japanese", entries: {} });
  try {
    for (const line of ["保存できません。", "¿qué pasó?", "No se pudo guardar."])
      assert.equal(errorText(line).text, line);
    for (const line of ["connection refused", "No such file or directory"])
      assert.notEqual(errorText(line).text, line);
    for (const line of ["TypeError: 保存できません。", "失敗\n at main", "長".repeat(201)])
      assert.notEqual(errorText(line).text, line);
  } finally {
    setDisplayLanguage("en");
  }
  assert.notEqual(errorText("保存できません。").text, "保存できません。");
  assert.equal(errorText("Failed.").text, "Failed.");
  assert.equal(errorText("실패.", undefined, "ko").text, "실패.");
});

test("a native dictation error is shown in the pack's words and other dictation events pass through", async () => {
  const { nativeSpeechEvent } = await import("../src/lib/speech-input.ts");
  const heard = "No voice was heard. Press the microphone and speak again.";
  setDisplayLanguage("en", { code: "ja", name: "Japanese", entries: { [heard]: "聞こえません" } });
  try {
    const failed = { id: "a", state: "error" as const, text: "", message: heard };
    assert.equal(nativeSpeechEvent(failed).message, "聞こえません");
    assert.equal(nativeSpeechEvent({ ...failed, message: "Unlisted" }).message, "Unlisted");
    const listening = { id: "a", state: "listening" as const, text: heard, message: heard };
    assert.deepEqual(nativeSpeechEvent(listening), listening);
  } finally {
    setDisplayLanguage("en");
  }
  assert.equal(
    nativeSpeechEvent({ id: "a", state: "error", text: "", message: heard }).message,
    heard,
  );
});
