import assert from "node:assert/strict";
import test from "node:test";
import type { FlowStep } from "../src/features/artifacts/author.ts";
import { conditionText, kindName, stepText } from "../src/lib/addon-draft.ts";
import { flowPicture } from "../src/lib/flow-diagram.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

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

test("flow steps and the diagram's fixed words", () => {
  const step = (over: object) => ({ id: "x", ...over }) as FlowStep;

  const run = (t: Text) => {
    const loop = step({ repeat: { while: { left: "{{loop.i}}", op: "lt", right: 3 }, max: 1 } });
    return [
      stepText(step({ if: { left: "{{inputs.a}}", op: "contains", right: "b" } }), t),
      stepText(step({ repeat: { while: { left: "n", op: "empty" }, max: 10 } }), t),
      stepText(loop, t),
      stepText(step({ ask: "Name?" }), t),
      stepText(step({ code: { language: "python" } }), t),
      stepText(step({}), t),
      conditionText({ left: "n", op: "gt", right: 2 }, t),
      kindName(t, "addon"),
      kindName(t, "workflow"),
      kindName(t, "script"),
      kindName(t, "connector"),
      flowPicture([step({ if: { left: "a", op: "eq", right: 1 } })], t)
        .source.split("\n")
        .filter((line) => /\(\[|-->\|/.test(line)),
    ];
  };
  assert.deepEqual(run(textFor("ko")), [
    "a 에 들어 있음: b 이면",
    "n 비었음 동안 반복 (최대 10번)",
    "i < 3 동안 반복 (최대 1번)",
    "물어보기: Name?",
    "코드 (python)",
    "확인",
    "n > 2",
    "애드온",
    "워크플로",
    "스크립트",
    undefined,
    ['begin(["시작"])', 'finish(["끝"])', "n0 -->|예| finish", "n0 -->|아니요| finish"],
  ]);
  assert.deepEqual(run(textFor("en")), [
    "If a contains b",
    "Repeat while n is empty (up to 10 times)",
    "Repeat while i < 3 (up to 1 time)",
    "Ask: Name?",
    "Code (python)",
    "Check",
    "n > 2",
    "Add-on",
    "Workflow",
    "Script",
    undefined,
    ['begin(["Start"])', 'finish(["End"])', "n0 -->|Yes| finish", "n0 -->|No| finish"],
  ]);
});
