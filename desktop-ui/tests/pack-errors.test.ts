import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("native speech errors use screen translations", async () => {
  const { nativeSpeechEvent } = await import("../src/lib/speech-input.ts");

  const source = readFileSync("../src-tauri/native/SpeechInput.swift", "utf8");
  const keys = Array.from(source.matchAll(/speechText\(locale, "([^"]+)"/g), (m) => m[1]);
  const catalog = JSON.parse(readFileSync("src/lib/translation-catalog.generated.json", "utf8"));
  assert.ok(keys.length);
  setDisplayLanguage("en", {
    code: "ja",
    name: "Japanese",
    entries: Object.fromEntries(keys.map((key) => [key, "翻訳"])),
  });
  try {
    for (const message of keys)
      assert.equal(
        nativeSpeechEvent({ id: "a", state: "error", text: "", message }).message,
        "翻訳",
      );
  } finally {
    setDisplayLanguage("en");
  }
  for (const key of keys) assert.ok(Object.hasOwn(catalog.screens, key), key);
});
