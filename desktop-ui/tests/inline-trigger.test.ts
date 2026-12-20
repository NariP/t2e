import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { findTrigger, rankByName, replaceTrigger } from "../src/lib/inline-trigger.ts";

const src = resolve(import.meta.dirname, "../src");
const read = (file: string) => readFileSync(resolve(src, file), "utf8");
const at = (text: string) => findTrigger(text.replace("|", ""), text.indexOf("|"), "/@");

test("a trigger opens on the word right before the caret, wherever the caret is", () => {
  assert.deepEqual(at("/co|"), { char: "/", query: "co", start: 0, end: 3, leading: true });
  assert.deepEqual(at("fix it then /co| later"), {
    char: "/",
    query: "co",
    start: 12,
    end: 15,
    leading: false,
  });
  assert.equal(at("ask @re| about this")?.query, "re");
  assert.equal(at("line one\n@|")?.char, "@");
  assert.equal(at("  /he|")?.leading, true);
});

test("paths, addresses and finished words do not open a list", () => {
  assert.equal(at("see src/lib|"), null);
  assert.equal(at("open https://example.test|"), null);
  assert.equal(at("mail a@b|"), null);
  assert.equal(at("/done |"), null);
  assert.equal(at("@{Review Lead}|"), null);
  assert.equal(at("plain|"), null);
});

test("picking replaces only the trigger word and leaves the rest of the draft", () => {
  const text = "fix it then /co later";
  const trigger = findTrigger(text, 15, "/");
  assert.ok(trigger);
  assert.deepEqual(replaceTrigger(text, trigger, "/code-review"), {
    text: "fix it then /code-review later",
    caret: 25,
  });
  assert.deepEqual(replaceTrigger(text, trigger, ""), { text: "fix it then later", caret: 12 });
  const end = findTrigger("ask @re", 7, "@");
  assert.ok(end);
  assert.deepEqual(replaceTrigger("ask @re", end, "@Reviewer"), {
    text: "ask @Reviewer ",
    caret: 14,
  });
});

test("names that start with the query come first, then names that contain it, then the rest", () => {
  const items = ["journal", "create", "code-review", "mcp", "decode"].map((name) => ({ name }));
  assert.deepEqual(
    rankByName(items, "co", (item) => item.name).map((item) => item.name),
    ["code-review", "decode", "journal", "create", "mcp"],
  );
  assert.deepEqual(
    rankByName(items, "", (item) => item.name),
    items,
  );
});

test("slash commands and bot mentions share one list and one keyboard path", () => {
  const launcher = read("components/slash-launcher.tsx");
  assert.match(launcher, /<InlineMenu/u);
  assert.match(launcher, /findTrigger\(/u);
  assert.match(launcher, /matchMentionBots\(/u);
  assert.match(read("components/remote-app.tsx"), /<InlineMenu/u);
  for (const view of ["today-workspace.tsx", "project-workspace.tsx"])
    assert.doesNotMatch(read(`components/${view}`), /BotMentionPopover|useBotMentions/u);
  const menu = read("components/inline-menu.tsx");
  assert.match(menu, /role="listbox"/u);
  assert.match(menu, /role="option"/u);
  assert.match(menu, /↑↓ 이동 · Enter 선택 · Esc 닫기/u);
});

test("a list row is one compact line, taller only for touch", async () => {
  const { JSDOM } = await import("jsdom");
  const css = read("components/inline-menu.css");
  const { window } = new JSDOM(`<style>${css}</style>
    <div class="slash-menu"><button class="inline-option" role="option"></button></div>
    <div class="slash-menu" data-touch><button class="inline-option" role="option"></button></div>`);
  const [row, touch] = [...window.document.querySelectorAll("button")];
  assert.equal(window.getComputedStyle(row).height, "32px");
  assert.equal(window.getComputedStyle(row).minHeight, "0px");
  assert.equal(window.getComputedStyle(touch).height, "44px");
});
