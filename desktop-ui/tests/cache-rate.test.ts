import assert from "node:assert/strict";
import test from "node:test";
import { cacheRate } from "../src/lib/context-usage.ts";

test("cache hit rate reads each engine report shape", () => {
  assert.equal(
    cacheRate({ cache_read_input_tokens: 90, cache_creation_input_tokens: 9, input_tokens: 1 }),
    90,
  );
  assert.equal(
    cacheRate({
      last: { cachedInputTokens: 78080, inputTokens: 78482 },
      total: { cachedInputTokens: 1, inputTokens: 100 },
    }),
    99,
  );
  assert.equal(cacheRate({ cachedInputTokens: 50, inputTokens: 100 }), 50);
  assert.equal(cacheRate({}), null);
  assert.equal(cacheRate(undefined), null);
});
