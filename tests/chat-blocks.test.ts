import assert from "node:assert/strict";
import test from "node:test";
import {
  blockLanguage,
  parseUi,
  schemas,
  splitBlocks,
} from "../src/features/chat-blocks/catalog.ts";

test("assistant blocks interleave text and declared views and preserve unknown fences literally", () => {
  const body = "Before\n```t2e-ui\n{}\n```\nAfter\n```js\nexample()\n```";
  assert.deepEqual(
    splitBlocks(body).map((b) => b.kind),
    ["text", "ui", "text"],
  );
  assert.match(splitBlocks(body)[2].value, /example\(\)/);
});
test("legacy soffy- blocks from imported conversations split the same as t2e- blocks", () => {
  const body = (language: string) => `Before\n\`\`\`${language}\n{"id":"r1"}\n\`\`\`\nAfter`;
  for (const name of ["ui", "next", "bot", "flow", "plan", "routine"])
    assert.deepEqual(
      splitBlocks(body(`soffy-${name}`)).map(({ kind, value }) => ({ kind, value })),
      splitBlocks(body(`t2e-${name}`)).map(({ kind, value }) => ({ kind, value })),
    );
  assert.equal(blockLanguage("soffy-ui"), "t2e-ui");
  assert.equal(blockLanguage("t2e-ui"), "t2e-ui");
  assert.equal(blockLanguage("js"), "js");
});
test("graphs reject unknown nodes, invalid props, cycles, shared nodes, hidden data and unsafe links", () => {
  const parse = (root: string, elements: object) => parseUi(JSON.stringify({ root, elements }));
  const text = { type: "Text", props: { text: "<script>example()</script>" } };
  const parent = { type: "Card", props: { title: "Record" }, children: ["body"] };
  assert.ok(parse("r", { r: parent, body: text }));
  for (const invalid of [
    { r: { ...parent, children: ["r"] } },
    { r: { ...parent, children: ["body", "body"] }, body: text },
    { r: text, hidden: text },
    { r: { ...text, props: { text: "A", onClick: "arbitrary" } } },
    { r: { type: "Execute", props: {} } },
    { r: { type: "Link", props: { label: "Bad", url: "javascript:void(0)" } } },
  ])
    assert.throws(() => parse("r", invalid));
  assert.ok(Object.keys(schemas).length >= 30);
});
