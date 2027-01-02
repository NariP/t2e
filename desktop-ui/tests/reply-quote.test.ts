import assert from "node:assert/strict";
import test from "node:test";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import { quoteText, withQuote } from "../src/lib/reply-quote.ts";

test("a reply quotes the selected text, or the first paragraph when nothing is selected", () => {
  const message = "First paragraph.\nSecond line.\n\nNext paragraph.";
  assert.equal(quoteText(message, ""), "First paragraph.\nSecond line.");
  assert.equal(quoteText(message, "  Next paragraph.  "), "Next paragraph.");
});
test("the quote goes in front of the request as a blockquote headed in the display language", (ctx) => {
  ctx.after(() => setDisplayLanguage("ko"));
  const quote = { messageId: "m1", author: "T2E", text: "Option 1\nOption 2" };
  const cases = [
    { language: "en", head: "> Reply to T2E’s message:" },
    { language: "ko", head: "> T2E의 메시지에 답글:" },
  ] as const;
  for (const { language, head } of cases) {
    setDisplayLanguage(language);
    assert.equal(
      withQuote("Do it this way", quote),
      `${head}\n> Option 1\n> Option 2\n\nDo it this way`,
    );
  }
  assert.equal(withQuote("Send as it is", undefined), "Send as it is");
});
