import assert from "node:assert/strict";
import { test } from "node:test";
import { ADVICE, inspect, report } from "../../scripts/translation-guard.mjs";

const lines = (file, code) => inspect(file, code).map((problem) => problem.line);

test("fixed text passes, with or without named values", () => {
  const code = [
    'import { useText } from "@/features/organizations/language";',
    "const t = useText();",
    'const a = t("Save", "저장");',
    'const b = t("{count} items", "{count}개", { count });',
    "const c = t(`Open`, `열기`);",
    "const d = t(",
    '  "A long sentence",',
    '  "긴 문장",',
    "  { name },",
    ");",
  ].join("\n");
  assert.deepEqual(lines("desktop-ui/src/example.tsx", code), []);
});

test("each kind of changing text in either argument is a problem", () => {
  const code = [
    'import { useText } from "@/features/organizations/language";',
    "const t = useText();",
    "const a = t(`${count} items`, `${count}개`);",
    'const b = t(label, "라벨");',
    'const c = t("Label", korean);',
    'const d = t(name(), "이름");',
    'const e = t(on ? "On" : "Off", "켜짐");',
    'const f = t("Hello " + name, "안녕 " + name);',
    "const g = t(...pair);",
    'const h = t(...pair, "x");',
    'const i = t("Ready", `${n}개 준비`, { n });',
  ].join("\n");
  assert.deepEqual(lines("desktop-ui/src/example.tsx", code), [3, 4, 5, 6, 7, 8, 9, 10, 11]);
});

test("a translator renamed from useText counts under its own name", () => {
  const code = [
    'import { useText } from "@/features/organizations/language";',
    "const say = useText();",
    'const a = say("Fixed", "고정");',
    "const b = say(`${n} left`, `${n}개 남음`);",
  ].join("\n");
  assert.deepEqual(lines("desktop-ui/src/example.tsx", code), [4]);
});

test("a parameter, variable or property typed Text counts as a translator", () => {
  const code = [
    'import type { Text } from "@/lib/translation";',
    "export function label(speak: Text, n: number) {",
    "  return speak(`${n} runs`, `${n}회`);",
    "}",
    "export const other = (say: Text) => say(word, word);",
    "type Props = { tell: Text };",
    'export const third = ({ tell }: Props) => tell("Fixed", "고정");',
    "export const fourth = (p: { tell: Text }) => tell(x, y);",
  ].join("\n");
  assert.deepEqual(lines("desktop-ui/src/lib/example.ts", code), [3, 5, 8]);
});

test("t and text count where the file imports useText or the Text type", () => {
  const code = [
    'import type { Text } from "@/features/organizations/language";',
    "export function heading(t: unknown, text: unknown) {",
    "  const first = t(a, b);",
    "  return [first, text(c, d)];",
    "}",
  ].join("\n");
  assert.deepEqual(lines("desktop-ui/src/lib/example.ts", code), [3, 4]);
});

test("unrelated functions named text or t in files without translation are left alone", () => {
  const code = [
    "const text = (value, fallback) => String(value ?? fallback);",
    "export const a = text(name, other);",
    "export const b = t(first, second);",
    "export const c = (node: Text) => node.data;",
  ].join("\n");
  assert.deepEqual(lines("desktop-ui/src/lib/example.ts", code), []);
});

test("a single-argument call is not a translation call", () => {
  const code = [
    'import { useText } from "@/features/organizations/language";',
    "const t = useText();",
    "const a = t(label);",
    "const b = text(label);",
  ].join("\n");
  assert.deepEqual(lines("desktop-ui/src/example.tsx", code), []);
});

test("the report names each problem with file and line and ends with one summary line", () => {
  const output = report({
    "desktop-ui/src/a.tsx": [{ line: 4 }, { line: 9 }],
    "addons/b.ts": [{ line: 2 }],
  });
  assert.equal(output.problems, 3);
  assert.ok(output.lines.includes("desktop-ui/src/a.tsx:4"));
  assert.ok(output.lines.includes("addons/b.ts:2"));
  assert.ok(output.lines.includes(ADVICE));
  assert.equal(output.lines.at(-1), "Translation guard: 3 problem(s).");
  assert.match(
    ADVICE,
    /named values, e\.g\. t\("\{count\} items", "[^"]*\{count\}[^"]*", \{ count \}\)/u,
  );
  const clean = report({});
  assert.equal(clean.problems, 0);
  assert.deepEqual(clean.lines, ["Translation guard: 0 problem(s)."]);
});

test("the bridge translator imported from its language module is checked the same way", () => {
  const code = [
    "import { text } from './language.ts';",
    "const a = text('Deploys.', '배포해요');",
    "const b = text('Script step: {reason}', '스크립트 단계: {reason}', { reason });",
    "const c = text(`Script step: ${reason}`, `스크립트 단계: ${reason}`);",
    "const d = text(reason, '이유');",
  ].join("\n");
  assert.deepEqual(lines("integrations/agent-bridge/risk.ts", code), [4, 5]);
});

test("a function that happens to be called text is not checked without the language module", () => {
  const code = ["import { text } from './format.ts';", "const a = text(value, other);"].join("\n");
  assert.deepEqual(lines("integrations/agent-bridge/format.ts", code), []);
});

test("screen words need translation or an explicit invariant literal", () => {
  for (const sample of ["<p>Open</p>", '<button title="Open"/>', '<input aria-label={"Open"}/>']) {
    assert.deepEqual(lines("desktop-ui/src/example.tsx", sample), [1]);
  }
  for (const sample of [
    '<p>{t("Open","열기")}</p>',
    '<code>{"Esc" as const}</code>',
    '<input placeholder={"example" as const}/>',
  ]) {
    assert.deepEqual(lines("desktop-ui/src/example.tsx", sample), []);
  }
});

test("language branches cannot choose display strings", () => {
  assert.deepEqual(
    lines("desktop-ui/src/example.tsx", 'const name = language === "en" ? "Save" : "저장";'),
    [1],
  );
});

test("a local translator cannot switch on a language flag", () => {
  assert.deepEqual(
    lines(
      "desktop-ui/src/example.tsx",
      'const ko = language === "ko"; const t = (a,b) => ko ? b : a;',
    ),
    [1],
  );
});

test("a translator cannot use an early return or a language flag parameter", () => {
  for (const source of [
    'function label(a,b) { if (language === "ko") return b; return a; }',
    "const select = (a,b,korean) => korean ? b : a;",
  ]) {
    assert.deepEqual(lines("desktop-ui/src/example.tsx", source), [1]);
  }
});

test("static template children and values cast to string still need translation", () => {
  for (const source of ["<p>{`Hello`}</p>", '<img alt={"Hello" as string}/>']) {
    assert.deepEqual(lines("desktop-ui/src/example.tsx", source), [1]);
  }
});
