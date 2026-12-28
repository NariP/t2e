import assert from "node:assert/strict";
import test from "node:test";
import { pageRequest } from "../../addons/youtube-player/ui/page-request.ts";
import { buildUi } from "../../tests/support/ui.mjs";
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

test("the English display recognizes player commands in both languages", async () => {
  setDisplayLanguage("en");
  const bundle = await buildUi({
    entryPoints: ["../addons/youtube-player/ui/request.ts"],
    bundle: true,
    write: false,
    format: "esm",
  });
  const { parseYoutube } = await import(
    `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`
  );
  assert.deepEqual(parseYoutube("티투이야, 유튜브 다음 영상"), { action: "next" });
  assert.deepEqual(parseYoutube("YouTube 다음 곡"), { action: "next" });
  assert.deepEqual(parseYoutube("youtube 제목을 검색해서 틀어줘!"), {
    action: "search",
    query: "제목",
    autoplay: true,
  });
  assert.deepEqual(parseYoutube("유튜브 재생목록"), {
    action: "search",
    query: "재생목록",
    autoplay: true,
  });
  assert.equal(parseYoutube("youtubevideo"), null);
  assert.equal(parseYoutube("유튜브에서"), null);
});
