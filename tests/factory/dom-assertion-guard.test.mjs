import assert from "node:assert/strict";
import test from "node:test";
import { inspectDomAssertions, inspectTestAssertions } from "../../scripts/dom-assertion-guard.mjs";

const lines = (code) => inspectDomAssertions("sample.test.mjs", code).map((p) => p.line);

test("comparing a DOM node directly, through a variable or through a helper is reported", () => {
  for (const code of [
    'assert.equal(doc.querySelector("a"), null);',
    'assert.strictEqual(\n  card?.querySelector("a") ?? null,\n  null,\n);',
    'const link = card.closest("a");\nassert.equal(link, undefined);',
    'const button = (name) => [...doc.querySelectorAll("button")].find((el) => el.name === name);\nassert.equal(button("save"), undefined);',
    'function rows() {\n  return [...doc.querySelectorAll("li")];\n}\nassert.equal(rows()[0], kept);',
    'const link = await view.find(() => doc.querySelector("a"), "link");\nassert.notEqual(link, other);',
    "assert.equal(doc.activeElement, input);",
    'assert.deepEqual([...doc.querySelectorAll("li")], []);',
  ])
    assert.equal(lines(code).length, 1, code);
});

test("comparing text, counts and booleans taken from the page passes", () => {
  for (const code of [
    'assert.ok(!doc.querySelector("a"));',
    'assert.ok(doc.querySelector("a") === link);',
    'assert.equal(doc.querySelector("a")?.textContent, undefined);',
    'assert.equal(doc.querySelectorAll("a").length, 0);',
    'assert.deepEqual([...doc.querySelectorAll("a")].map((el) => el.textContent), []);',
    'assert.deepEqual(Array.from(doc.querySelectorAll("a"), (el) => el.id), []);',
    'const names = () => {\n  const list = doc.querySelector("ul");\n  return list && [...list.children].map((el) => el.id);\n};\nassert.deepEqual(names(), []);',
    "assert.equal(response.body, expected);",
  ])
    assert.deepEqual(lines(code), [], code);
});

test("no test compares a DOM node", async () => {
  assert.deepEqual(await inspectTestAssertions(), []);
});
