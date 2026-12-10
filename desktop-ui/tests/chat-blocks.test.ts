import assert from "node:assert/strict";
import test from "node:test";
import {
  blockLanguage,
  cardReference,
  chartDomain,
  chartSchema,
  parseBlock,
  routineReferenceSchema,
  validateDiagram,
} from "../src/lib/chat-blocks.ts";
test("charts validate numeric data, bounded size and partial streamed JSON", () => {
  const source = {
    type: "bar",
    title: "값 비교",
    data: [
      { label: "양수", value: 20 },
      { label: "음수", value: -10 },
    ],
  };
  const chart = parseBlock(chartSchema, JSON.stringify(source));
  assert.deepEqual(chartDomain(chart.data), { min: -10, max: 20 });
  assert.deepEqual(chartDomain([{ label: "zero", value: 0 }]), { min: 0, max: 1 });
  for (const value of [
    '{"type":"bar"',
    JSON.stringify({ ...source, type: "script" }),
    JSON.stringify({ ...source, data: [{ label: "x", value: "123" }] }),
    JSON.stringify({ ...source, data: Array(41).fill(source.data[0]) }),
  ])
    assert.throws(() => parseBlock(chartSchema, value));
});
test("routine references cannot supply project scope or claimed state", () => {
  assert.deepEqual(parseBlock(routineReferenceSchema, '{"id":"daily-digest"}'), {
    id: "daily-digest",
  });
  for (const source of [
    '{"id":""}',
    '{"id":"abc","projectId":"other"}',
    '{"id":"abc","enabled":true}',
  ])
    assert.throws(() => parseBlock(routineReferenceSchema, source));
});
test("diagrams reject config, links and embedded content", () => {
  assert.equal(
    validateDiagram("flowchart LR\n A[메일] --> B[중요도 분류]"),
    "flowchart LR\n A[메일] --> B[중요도 분류]",
  );
  assert.equal(
    validateDiagram('flowchart LR\n A["예약 루틴<br/>매일 12:10"] --> B["봇<BR>시작"]'),
    'flowchart LR\n A["예약 루틴<br/>매일 12:10"] --> B["봇<br/>시작"]',
  );
  assert.throws(() => validateDiagram('graph LR\na["x<br/><img src=x>"]'), /넣을 수 없어요/);
  for (const source of [
    '%%{init: {securityLevel:"loose"}}%%\ngraph LR\na-->b',
    'graph LR\nclick A "https://example.com"',
    "graph LR\na[<img src=x>]",
    "---\nconfig: {}",
    'graph LR\nA@{img: "https://example.com"}',
    "graph LR\nstyle A fill:url(//example.com)",
  ])
    assert.throws(() => validateDiagram(source));
});
test("legacy soffy- blocks from imported conversations use the same renderer as t2e- blocks", () => {
  for (const name of ["ui", "chart", "next", "bot", "bot-tasks", "flow", "plan", "git", "pr-stack"])
    assert.equal(blockLanguage(`soffy-${name}`), `t2e-${name}`);
  assert.equal(blockLanguage("t2e-ui"), "t2e-ui");
  assert.equal(blockLanguage("mermaid"), "mermaid");
  assert.equal(blockLanguage("soffy"), "soffy");
});
test("bot and flow cards draw only from a saved proposal id, never from proposal content", () => {
  assert.equal(cardReference('{"id":"proposal-7"}'), "proposal-7");
  assert.equal(
    cardReference('{"id":"0b6f3c1e-2f4a-4a51-9d3e-6a1f2c3b4d5e"}'),
    "0b6f3c1e-2f4a-4a51-9d3e-6a1f2c3b4d5e",
  );
  for (const source of [
    '{"kind":"propose","definition":{"name":"Pasted","duty":"x","skills":[],"projects":[],"runner":null}}',
    '{"kind":"memory","patch":{"add":["Pasted line"]}}',
    '{"title":"Pasted","steps":[{"kind":"user","title":"Do it"}]}',
    '{"id":"proposal-7","kind":"propose"}',
    '{"id":""}',
    "not json",
  ])
    assert.equal(cardReference(source), null);
});
