import assert from "node:assert/strict";
import test from "node:test";
import { showIn } from "../../integrations/agent-bridge/language.ts";
import { runGemini } from "../../integrations/agent-bridge/run-gemini.ts";

function host(config, context) {
  return {
    config: { agyPath: "/usr/bin/false", ...config },
    emit() {},
    appTool: async () => ({}),
    finish() {},
    ask: async () => ({}),
    fullContext: () => context,
    cleanEnv: () => ({}),
  };
}

for (const [language, guidance] of [
  [
    "en",
    "Gemini can't run /commands or skills. Remove the slash, or switch to a runner that has the skill.",
  ],
  [
    "ko",
    "Gemini는 /명령과 스킬을 쓸 수 없어요. /를 빼고 요청하거나, 그 스킬이 있는 실행기로 바꿔 주세요.",
  ],
]) {
  test(`a request that starts with a slash is declined on every turn with what to do instead (${language})`, async () => {
    showIn(language);
    const firstTurn = host({ prompt: "/find-more about the interview" }, "Shared rules");
    const laterTurn = host({ prompt: "  /find-more again", resume: "earlier" }, "");
    await assert.rejects(runGemini(firstTurn), { message: guidance });
    await assert.rejects(runGemini(laterTurn), { message: guidance });
  });
}
