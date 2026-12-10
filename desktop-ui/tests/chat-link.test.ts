import assert from "node:assert/strict";
import test from "node:test";
import { chatLinkTarget, chatWebUrl } from "../src/lib/chat-link.ts";
test("ordinary links open externally; command-click opens the app browser only on desktop", () => {
  assert.equal(chatLinkTarget(false, false), "external");
  assert.equal(chatLinkTarget(true, false), "in-app");
  assert.equal(chatLinkTarget(true, true), "external");
});
test("navigation accepts absolute web URLs without credentials", () => {
  assert.equal(
    chatWebUrl("https://example.com/path?q=hello#part"),
    "https://example.com/path?q=hello#part",
  );
  for (const url of [
    "javascript:alert(1)",
    "file:///tmp/test",
    "/remote",
    "https://user:password@example.com",
    undefined,
  ])
    assert.equal(chatWebUrl(url), null);
});
