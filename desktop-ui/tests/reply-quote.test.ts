import assert from "node:assert/strict";
import test from "node:test";
import { quoteText, withQuote } from "../src/lib/reply-quote.ts";

test("a reply quotes the selected text, or the first paragraph when nothing is selected", () => {
  const message = "첫 문단이에요.\n둘째 줄.\n\n다음 문단.";
  assert.equal(quoteText(message, ""), "첫 문단이에요.\n둘째 줄.");
  assert.equal(quoteText(message, "  다음 문단.  "), "다음 문단.");
});
test("the quote goes in front of the request as a blockquote", () => {
  assert.equal(
    withQuote("이대로 해 줘", { messageId: "m1", author: "티투이", text: "1안\n2안" }),
    "> 티투이의 메시지에 답글:\n> 1안\n> 2안\n\n이대로 해 줘",
  );
  assert.equal(withQuote("그냥 보내기", undefined), "그냥 보내기");
});
