import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

test("dictation failures use the requested locale", { skip: process.platform !== "darwin" }, () => {
  const source = readFileSync("src-tauri/native/SpeechInput.swift", "utf8");
  const helper = source.slice(
    source.indexOf("private func speechText"),
    source.indexOf("#if compiler"),
  );
  const result = spawnSync("swift", ["-"], {
    encoding: "utf8",
    input: `import Foundation
${helper}
for locale in ["en-US","ko-KR"] {
 print(speechFailureMessage(NSError(domain:"kAFAssistantErrorDomain",code:1110),locale))
}`,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), [
    "No voice was heard. Press the microphone and speak again.",
    "음성이 들리지 않았어요. 마이크를 누르고 다시 말해 주세요.",
  ]);
});
