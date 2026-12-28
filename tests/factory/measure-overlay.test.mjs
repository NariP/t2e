import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("overlay measures Korean requests against English tool responses", async () => {
  const source = await readFile("scripts/measure-overlay.mjs", "utf8");
  assert.match(source, /text is required\./);
  assert.match(source, /Set body to the exact text the script sends\./);
  const fixture = JSON.parse(await readFile("scripts/measure-overlay.ko.json", "utf8"));
  assert.match(source, /measure-overlay\.ko\.json/);
  assert.doesNotMatch(source, /[가-힣]/u);
  assert.equal(fixture.reply, "10분 늦어");
  const prompts = [...source.matchAll(/prompt: ko\.prompts\.(\w+)/gu)].map((match) => match[1]);
  assert.equal(prompts.length, 16);
  assert.deepEqual(prompts, Object.keys(fixture.prompts));
  assert.equal(fixture.prompts.reply, "Fixture Chat에서 민수한테 '10분 늦어' 라고 보내줘");
  assert.equal(fixture.prompts.find, fixture.prompts.hidden);
  assert.deepEqual(fixture.browserTitles, [
    "견적 요청 목록 - Fixture Browser - 미나 (acmebuild.com)",
    "detail-section--unavailable - Fixture Browser - 미나 (개인)",
  ]);
  assert.deepEqual(fixture.longChat, ["수진", "내일 봐요"]);
});
