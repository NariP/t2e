import assert from "node:assert/strict";
import test from "node:test";
import { noticeTimeline } from "../src/lib/notice-timeline.ts";

test("unchanged arrivals share their stored anchors", () => {
  const stored = { a: { batch: 1, after: "m" } };
  assert.equal(noticeTimeline([], [], stored).anchors, stored);
  const notice = { id: "b", timestamp: "2026-01-01", service: "fixture" } as Parameters<
    typeof noticeTimeline
  >[1][number];
  const added = noticeTimeline([], [notice], stored).anchors;
  assert.deepEqual(added.b, { batch: 2, after: "" });
  assert.ok(!Object.hasOwn(stored, "b"));
  assert.equal(noticeTimeline([], [notice], added).anchors, added);
  const full = Object.fromEntries(
    Array.from({ length: 5001 }, (_, i) => [String(i), { after: "", batch: i + 1 }]),
  );
  const trimmed = noticeTimeline([], [], full).anchors;
  assert.equal(Object.keys(trimmed).length, 5000);
  assert.ok(!("0" in trimmed));
});
test("settled markdown stays intact across streaming, fences and references", async () => {
  const { streamingMarkdown } = await import("../src/lib/streaming-markdown.ts");
  const prefix = `${"paragraph ".repeat(100)}\n\n`;
  for (const fence of ["```", "~~~"]) {
    const code = `${fence}ts\n${"line\n\n".repeat(250)}`;
    const start = prefix + code;
    assert.deepEqual(streamingMarkdown(start), [prefix, code]);
    const more = `${start}${fence}\n\nend`;
    assert.deepEqual(streamingMarkdown(more), [prefix, `${code}${fence}\n\n`, "end"]);
    assert.deepEqual(
      streamingMarkdown(`${more}!`).slice(0, -1),
      streamingMarkdown(more).slice(0, -1),
    );
    const ref = `${more}\n\n[link]: https://example.test`;
    assert.deepEqual(streamingMarkdown(ref), [ref]);
  }
  const item = `- ${"item ".repeat(180)}\n\n  indented continuation\n\n`;
  assert.deepEqual(streamingMarkdown(`${item}next paragraph`), [item, "next paragraph"]);
});
