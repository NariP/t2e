import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { isFirstLoad } from "../src/lib/chat-loading.ts";
const src = resolve(import.meta.dirname, "../src/components");
test("only a conversation with no messages yet shows the loading screen", () => {
  assert.equal(isFirstLoad({ summaryOnly: true, messages: [] }), true);
  assert.equal(isFirstLoad({ summaryOnly: true, messages: [{}] }), false);
  assert.equal(isFirstLoad({ summaryOnly: false, messages: [] }), false);
  assert.equal(isFirstLoad({ messages: [] }), false);
});
test("the transcript draws nothing else while the loading screen is up", () => {
  const view = readFileSync(resolve(src, "virtual-messages.tsx"), "utf8");
  assert.match(view, /<ChatLoading loading=\{firstLoad\}/u);
  assert.match(view, /\{!firstLoad && <LoadedVirtualMessages/u);
});
test("the loading screen fades out and holds still for reduced motion", () => {
  const view = readFileSync(resolve(src, "chat-loading.tsx"), "utf8");
  assert.match(view, /transition-opacity/u);
  assert.match(view, /data-\[leaving\]:opacity-0/u);
  assert.match(view, /motion-reduce:transition-none/u);
  assert.match(view, /motion-reduce:animate-none/u);
});
