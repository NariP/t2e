import assert from "node:assert/strict";
import test from "node:test";
import { followsBottom } from "../src/lib/follow-bottom.ts";
import { estimateMessageHeight } from "../src/lib/message-height.ts";
import type { Session } from "../src/lib/workspace.ts";

const at = (left: number, height = 1000) => ({ top: height - 400 - left, height });
const move = (following: boolean, from: number, to: number, grewBy = 0) =>
  followsBottom(following, at(from), { ...at(to, 1000 + grewBy), bottom: 600 + grewBy });

test("moving up a little from the bottom stops following, so new text cannot pull the reader back down", () => {
  assert.equal(move(true, 0, 20), false);
  assert.equal(move(false, 20, 70), false);
  assert.equal(move(false, 70, 70), false, "staying there does not start following again");
});

test("following starts again near the bottom on the way down", () => {
  assert.equal(move(false, 200, 60), true);
  assert.equal(move(false, 200, 90), false);
  assert.equal(move(false, 20, 0), true);
});

test("an answer that grows while the reader is at the bottom keeps being followed", () => {
  assert.equal(move(true, 0, 30, 30), true);
  assert.equal(move(false, 30, 60, 30), false);
  assert.equal(move(true, 0, 4), true, "a bounce at the very bottom is not a move up");
});

test("the height guessed for a message that is not drawn yet grows with its text, code and tables", () => {
  const message = (text: string, role = "assistant") =>
    ({ id: "1", role, text }) as Session["messages"][number];
  const guess = (text: string, width = 390, role?: string) =>
    estimateMessageHeight(message(text, role), width);
  const short = guess("짧은 답");
  assert.ok(short < 180);
  assert.ok(guess("긴 문단이에요. ".repeat(60)) > short * 3);
  assert.ok(
    guess("a long paragraph ".repeat(60), 390) > guess("a long paragraph ".repeat(60), 800),
  );
  assert.ok(guess(`\`\`\`ts\n${"code\n".repeat(20)}\`\`\``) > 400);
  assert.ok(guess(`| a | b |\n|---|---|\n${"| 1 | 2 |\n".repeat(8)}`) > 500);
  assert.ok(guess("짧은 말", 390, "user") < short);
});
