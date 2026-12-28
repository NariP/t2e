import assert from "node:assert/strict";
import test from "node:test";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import { quoteText, withQuote } from "../src/lib/reply-quote.ts";
import { textFor } from "../src/lib/translation.ts";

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

for (const lang of ["en", "ko"] as const) {
  test(`a reply includes the author and selected text in ${lang}`, (ctx) => {
    ctx.after(() => setDisplayLanguage("ko"));
    setDisplayLanguage(lang);
    const t = textFor(lang);

    assert.equal(
      withQuote("OK", { author: "A", text: "Hi" }),
      t("> Reply to A’s message:\n> Hi\n\nOK", "> A의 메시지에 답글:\n> Hi\n\nOK"),
    );
  });
}
