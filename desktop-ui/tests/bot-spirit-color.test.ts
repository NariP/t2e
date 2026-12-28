import assert from "node:assert/strict";
import test from "node:test";
import { botColors, botTails, mixColor } from "../src/lib/bot-spirit.ts";
import { themeColor } from "../src/lib/theme-color.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

test("mixColor expands 3-digit shorthand hex identically to 6-digit hex", () => {
  assert.equal(mixColor("#ff8fc0", "#fff", 0.84), mixColor("#ff8fc0", "#ffffff", 0.84));
  assert.match(mixColor("#ff8fc0", "#fff", 0.84), /^#[0-9a-f]{6}$/u);
  assert.equal(mixColor("#e2649d", "#000", 0.2), mixColor("#e2649d", "#000000", 0.2));
});

test("mixColor supports rgb() and rgba() CSS strings", () => {
  assert.equal(
    mixColor("#ff8a3d", "rgb(255, 255, 255)", 0.84),
    mixColor("#ff8a3d", "#ffffff", 0.84),
  );
  assert.equal(mixColor("rgba(255, 138, 61, 1)", "#fff", 0.5), mixColor("#ff8a3d", "#ffffff", 0.5));
});

test("mixColor never returns NaN when an input color is empty or unready", () => {
  assert.equal(mixColor("#ff8fc0", "", 0.84), "#ff8fc0");
  assert.equal(mixColor("", "#fff", 0.84), "#ffffff");
  assert.equal(mixColor("", "", 0.5), "");
});

test("themeColor skips caching empty values, caches ready values, and invalidates on theme change", (t) => {
  const prevDoc = globalThis.document;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  t.after(() => {
    if (prevDoc === undefined) Reflect.deleteProperty(globalThis, "document");
    else globalThis.document = prevDoc;
    if (prevGetComputedStyle === undefined) Reflect.deleteProperty(globalThis, "getComputedStyle");
    else globalThis.getComputedStyle = prevGetComputedStyle;
  });

  const root = { className: "light", dataset: { theme: "light" } };
  let tokenValue = "";
  let reads = 0;

  globalThis.document = { documentElement: root } as unknown as Document;
  globalThis.getComputedStyle = (() =>
    ({
      getPropertyValue(prop: string) {
        if (prop === "--spirit-light") {
          reads += 1;
          return tokenValue;
        }
        return "";
      },
    }) as unknown as CSSStyleDeclaration) as typeof globalThis.getComputedStyle;

  assert.equal(themeColor("spirit-light"), "");
  tokenValue = "#fff";
  assert.equal(themeColor("spirit-light"), "#fff");
  assert.equal(reads, 2);

  assert.equal(themeColor("spirit-light"), "#fff");
  assert.equal(reads, 2);

  root.className = "dark";
  root.dataset.theme = "dark";
  tokenValue = "#111";
  assert.equal(themeColor("spirit-light"), "#111");
  assert.equal(reads, 3);
});

test("bot character tails and colors", () => {
  const run = (t: Text) => [botTails(t).map((x) => x.label), botColors(t).map((x) => x.label)];
  assert.deepEqual(run(textFor("ko")), [
    ["오른쪽 꼬리", "왼쪽 꼬리", "두 갈래", "말린 꼬리", "깃털", "방울"],
    ["분홍", "하늘", "진분홍", "산호", "보라", "민트", "노랑", "주황"],
  ]);
  assert.deepEqual(run(textFor("en")), [
    ["Right tail", "Left tail", "Forked tail", "Curled tail", "Feather", "Bobble"],
    ["Pink", "Sky blue", "Deep pink", "Coral", "Violet", "Mint", "Yellow", "Orange"],
  ]);
});
