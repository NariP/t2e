import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { computedStyles } from "../../tests/support/ui.mjs";
import { tagRanges, tagSegments, taggedSkills } from "../src/lib/skill-tags.ts";

const catalog = [
  { name: "code-review", insert: "/code-review ", enabled: true, description: "", kind: "skill" },
  { name: "simplify", insert: "/simplify", enabled: true, description: "", kind: "skill" },
  { name: "clear", insert: "/clear", enabled: true, description: "", kind: "command" },
  { name: "off", insert: "/off", enabled: false, description: "", kind: "skill" },
  { name: "triage", insert: "$triage", enabled: true, description: "", kind: "skill" },
];

test("skills tagged after the first word are collected once each, in order", () => {
  assert.deepEqual(taggedSkills("look /simplify then /code-review and /simplify", catalog), [
    { name: "simplify", insert: "/simplify" },
    { name: "code-review", insert: "/code-review" },
  ]);
  assert.deepEqual(taggedSkills("use $triage\non this", catalog), [
    { name: "triage", insert: "$triage" },
  ]);
});

test("a leading command, runner commands, disabled skills and unknown words are not tags", () => {
  assert.deepEqual(taggedSkills("/code-review the diff", catalog), []);
  assert.deepEqual(taggedSkills("  /code-review then /simplify", catalog), [
    { name: "simplify", insert: "/simplify" },
  ]);
  assert.deepEqual(taggedSkills("run /clear /off /nope src/simplify", catalog), []);
  assert.deepEqual(taggedSkills("", catalog), []);
});

test("no more than eight skills are sent", () => {
  const many = Array.from({ length: 12 }, (_, i) => ({
    name: `s${i}`,
    insert: `/s${i}`,
    enabled: true,
    description: "",
    kind: "skill",
  }));
  assert.equal(taggedSkills(`go ${many.map((c) => c.insert).join(" ")}`, many).length, 8);
});

test("bot mentions and known skills are located for highlighting", () => {
  const text = "@Reviewer look /simplify and @{Review Lead} too, not a@b or /nope";
  assert.deepEqual(
    tagRanges(text, catalog).map((r) => [r.kind, text.slice(r.start, r.end)]),
    [
      ["bot", "@Reviewer"],
      ["skill", "/simplify"],
      ["bot", "@{Review Lead}"],
    ],
  );
});

test("only bots that exist are highlighted when the bot list is known", () => {
  const text = "@Reviewer and @here";
  assert.deepEqual(
    tagRanges(text, catalog, ["@Reviewer"]).map((r) => text.slice(r.start, r.end)),
    ["@Reviewer"],
  );
});

test("the highlight layer repeats the draft exactly, marking only the tags", () => {
  const text = "ask @Reviewer to /simplify\nplease";
  const parts = tagSegments(text, tagRanges(text, catalog));
  assert.equal(parts.map((p) => p.text).join(""), text);
  assert.deepEqual(
    parts.filter((p) => p.kind).map((p) => [p.kind, p.text]),
    [
      ["bot", "@Reviewer"],
      ["skill", "/simplify"],
    ],
  );
  assert.deepEqual(tagSegments("plain", []), [{ text: "plain" }]);
});

test("the highlight layer lies over the draft without taking clicks or joining the composer's rows", async (t) => {
  const components = resolve(import.meta.dirname, "../src/components");
  const style = await computedStyles(
    t,
    `<form class="work-compose"><div class="tag-highlights"></div><div class="row"></div></form>`,
    resolve(components, "chat-composer.css"),
    resolve(components, "tag-highlights.css"),
  );
  const layer = style(".tag-highlights");
  assert.deepEqual(
    [layer.position, layer.pointerEvents, layer.whiteSpace],
    ["absolute", "none", "pre-wrap"],
  );
  const placed = (selector: string) => [style(selector).display, style(selector).marginTop];
  assert.deepEqual(placed(".row"), ["flex", "10px"]);
  assert.deepEqual(placed(".tag-highlights"), ["block", "0"]);
});

test("empty highlights share a frozen snapshot", () => {
  const empty = tagRanges("", catalog);
  for (const value of ["hello", "more prose", "/nope"])
    assert.equal(tagRanges(value, catalog), empty);
  assert.ok(Object.isFrozen(empty));
});
