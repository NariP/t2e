import assert from "node:assert/strict";
import test from "node:test";
import { flowPicture } from "../src/lib/flow-diagram.ts";
import { textFor } from "../src/lib/translation.ts";

const average = [
  {
    id: "loop",
    repeat: { while: { left: "{{loop.i}}", op: "lt", right: 3 }, max: 10 },
    steps: [
      { id: "x", ask: "숫자" },
      { id: "add", code: { source: "x" } },
    ],
  },
  { id: "avg", code: { source: "x" } },
];

test("the average flow draws its loop back to the condition and one way out", () => {
  const { source, nodes } = flowPicture(average, textFor("ko"));
  assert.deepEqual(
    [...nodes],
    [
      ["n0", "loop"],
      ["n1", "x"],
      ["n2", "add"],
      ["n3", "avg"],
    ],
  );
  for (const line of [
    "begin --> n0",
    "n0 -->|예| n1",
    "n1 --> n2",
    "n2 --> n0",
    "n0 -->|아니요| n3",
    "n3 --> finish",
  ])
    assert.ok(source.split("\n").includes(line), line);
  assert.match(source, /n0\{"/);
  assert.match(source, /n1\[\/"/);
});

test("both branches meet again and an empty side goes straight on", () => {
  const { source } = flowPicture(
    [
      {
        id: "size",
        if: { left: 1, op: "gt", right: 0 },
        // biome-ignore lint/suspicious/noThenProperty: 저장 형식의 갈래 이름이다
        then: [{ id: "big", do: "generate" }],
      },
      { id: "end", do: "sessions" },
    ],
    textFor("ko"),
  );
  assert.match(source, /n0 -->\|예\| n1/);
  assert.match(source, /n1 --> n2/);
  assert.match(source, /n0 -->\|아니요\| n2/);
});

test("step text can not break out of its label", () => {
  const { source } = flowPicture(
    [{ id: "a", ask: '"] --> evil["<img onerror=x>`%%{init}%%\nclick n0 href "javascript:1"' }],
    textFor("ko"),
  );
  const line = source.split("\n").find((row) => row.startsWith("n0"));
  assert.match(line ?? "", /^n0\[\/"[^"`<>#;]*"\/\]$/u);
  assert.equal(source.split("\n").length, 6);
});

test("sixty steps stay within the size mermaid accepts", () => {
  const steps = Array.from({ length: 60 }, (_, i) => ({ id: `step-${i}`, ask: "?".repeat(300) }));
  assert.ok(flowPicture(steps, textFor("ko")).source.length < 20000);
});
