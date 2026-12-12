import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveImagesAtCompaction } from "../../integrations/agent-bridge/attachments.ts";
import {
  CONTEXT_BUDGET_TOKENS,
  CompactionGate,
} from "../../integrations/agent-bridge/context-budget.ts";

const image = (rest = {}) => ({
  type: "image",
  source: { type: "base64", media_type: "image/png", data: "QUJD" },
  ...rest,
});
const conversation = () => [
  { role: "user", content: [{ type: "text", text: "look" }, image({ title: "login.png" })] },
  { role: "assistant", content: [{ type: "text", text: "ok" }] },
  {
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: "a", content: [{ type: "text", text: "shot" }, image()] },
      { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
    ],
  },
  { role: "user", content: [image({ title: "recent.png" })] },
  { role: "user", content: "plain" },
];

test("images before the compaction boundary become short notes, also inside tool results", () => {
  const before = conversation();
  const after = archiveImagesAtCompaction(before, 3);
  assert.deepEqual(after[0].content, [
    { type: "text", text: "look" },
    { type: "text", text: "[image archived at compaction: login.png]" },
  ]);
  assert.deepEqual(after[2].content, [
    {
      type: "tool_result",
      tool_use_id: "a",
      content: [
        { type: "text", text: "shot" },
        { type: "text", text: "[image archived at compaction: image/png 2]" },
      ],
    },
    { type: "text", text: "[image archived at compaction: image 3]" },
  ]);
  assert.doesNotMatch(JSON.stringify(after.slice(0, 3)), /QUJD/);
  assert.deepEqual(before, conversation());
});

test("messages at or after the boundary stay byte for byte the same", () => {
  for (const boundary of [0, 1, 2, 3, 4, 5]) {
    const before = conversation();
    const bytes = before.map((message) => JSON.stringify(message));
    const after = archiveImagesAtCompaction(before, boundary);
    assert.equal(after.length, before.length);
    for (let index = boundary; index < before.length; index += 1) {
      assert.equal(after[index], before[index]);
      assert.equal(JSON.stringify(after[index]), bytes[index]);
    }
  }
  const untouched = conversation();
  assert.equal(archiveImagesAtCompaction(untouched, 0), untouched);
  assert.equal(archiveImagesAtCompaction(untouched, -1), untouched);
});

test("archiving the same boundary twice changes nothing the second time", () => {
  const once = archiveImagesAtCompaction(conversation(), 4);
  assert.equal(archiveImagesAtCompaction(once, 4), once);
});

test("the budget gate opens once per crossing, never on every turn above the budget", () => {
  const gate = new CompactionGate();
  const turns = [
    1000,
    CONTEXT_BUDGET_TOKENS,
    CONTEXT_BUDGET_TOKENS + 1,
    5000,
    CONTEXT_BUDGET_TOKENS,
  ];
  assert.deepEqual(
    turns.map((used) => gate.crossed(used)),
    [false, true, false, false, true],
  );
});
