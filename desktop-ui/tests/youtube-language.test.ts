import assert from "node:assert/strict";
import test from "node:test";
import { pageRequest } from "../../addons/youtube-player/ui/page-request.ts";
import { setDisplayLanguage } from "../src/lib/error-text.ts";

for (const [language, message] of [
  ["en", "The volume is out of range."],
  ["ko", "음량 범위 오류"],
] as const) {
  test(`YouTube commands use ${language}`, () => {
    setDisplayLanguage(language);
    assert.throws(() => pageRequest("volume", 2), { message });
  });
}
