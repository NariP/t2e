import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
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

test("the shared composer draws tag highlights from the launcher", () => {
  const src = resolve(import.meta.dirname, "../src/components");
  const composer = readFileSync(resolve(src, "chat-composer.tsx"), "utf8");
  assert.match(composer, /<TagHighlights\s+input=\{inputRef\}/u);
  assert.match(readFileSync(resolve(src, "slash-launcher.tsx"), "utf8"), /tags: tagRanges\(/u);
  const css = readFileSync(resolve(src, "tag-highlights.css"), "utf8");
  assert.match(css, /pointer-events: none/u);
  assert.match(css, /white-space: pre-wrap/u);
});
test("the composer's row layout for its child blocks leaves the highlight layer alone", () => {
  const css = readFileSync(
    resolve(import.meta.dirname, "../src/components/chat-composer.css"),
    "utf8",
  );
  const rows = [
    ...css.matchAll(/\.work-compose\s*>\s*:is\(div, \[data-block="div"\]\)([^{,]*)\{/gu),
  ]
    .map((m) => m[1] ?? "")
    .filter((rest) => !rest.includes(">"));
  assert.ok(rows.length > 0);
  for (const rest of rows) assert.match(rest, /:not\(\.tag-highlights\)/u);
});
