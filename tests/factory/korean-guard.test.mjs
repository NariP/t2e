import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { compare, inspect, koreanTestNames, scan } from "../../scripts/korean-guard.mjs";

test("Korean in a screen counts unless it is the Korean side of a translation", () => {
  const code = [
    "const t = useText();",
    'const title = "설정";',
    'const save = t("Save", "저장");',
    'const failed = { ko: "실패했어요", en: "Failed" };',
    'const label = language === "ko" ? "열기" : "Open";',
    'const shown = <p title="도움말">안녕하세요</p>;',
    "const asks = /삭제|지워/u;",
    "const long = t(",
    '  "A long English sentence",',
    '  "긴 한국어 문장",',
    ");",
    "const note = `총 ${n}개`;",
  ].join("\n");
  assert.deepEqual(inspect("desktop-ui/src/example.tsx", code), [2, 5, 6, 7, 12]);
});

test("the English side of a translation may not hold Korean, and a renamed translator still counts as one", () => {
  const code = [
    "const t = useText();",
    "const say = useText();",
    'const name = t("한국어", "한국어");',
    'const ask = say("What should I do?", "무엇을 할까요?");',
    'const other = label("Open", "열기");',
    'const names = { ko: "한국어", en: "English" };',
  ].join("\n");
  assert.deepEqual(inspect("desktop-ui/src/example.tsx", code), [3, 5]);
});

test("Korean in Rust counts unless language.text or the Korean arm holds it", () => {
  const code = [
    "fn a(language: Language) -> String {",
    '    let plain = "대화를 찾을 수 없어요.";',
    "    let both = language.text(",
    '        "Not found.",',
    '        "찾을 수 없어요.",',
    "    );",
    '    let bar = in_language(&root, "보냈어요", "Sent");',
    '    let said = said_in(language, "닫았어요", "Closed");',
    "    match language {",
    '        Language::Korean => format!("{}번", version),',
    '        Language::English => format!("number {}", version),',
    "    }",
    '    let raw = r#"한국어로 요약한다"#;',
    '    let name = context("요청");',
    "}",
    "#[cfg(test)]",
    "mod tests {",
    '    const EXPECTED: &str = "테스트 기대값";',
    "}",
  ].join("\n");
  assert.deepEqual(inspect("src-tauri/src/example.rs", code), [2, 7, 8, 13, 14]);
});

test("Korean in the English position of language.text counts", () => {
  const code = [
    "fn a(language: Language, name: &str) -> String {",
    '    let swapped = language.text("닫기", "Close");',
    '    let ok = language.text("Close", "닫기");',
    "    let built = language.text(",
    '        format!("{name} 파일이 없어요."),',
    '        format!("The file {name} is missing."),',
    "    );",
    "    let fine = language.text(",
    '        format!("The file {name} is missing."),',
    '        format!("{name} 파일이 없어요."),',
    "    );",
    '    let nested = language.text(label(language.text("Chat", "대화")), wrap("대화"));',
    '    let alone = text("혼자");',
    "    built",
    "}",
  ].join("\n");
  assert.deepEqual(inspect("src-tauri/src/example.rs", code), [2, 5, 13]);
});

test("Korean after a test module declaration still counts as product code", () => {
  const code = [
    "#[cfg(test)]",
    '#[path = "example_tests.rs"]',
    "mod tests;",
    'const NOTICE: &str = "선언 뒤의 제품 글";',
    "#[cfg(test)]",
    "mod inline {",
    '    const EXPECTED: &str = "테스트 기대값";',
    "}",
    'fn after() -> &\'static str { "테스트 모듈 뒤의 제품 글" }',
    "#[test]",
    'fn checks() { assert_eq!(after(), "테스트 함수 안"); }',
    "#[cfg(test)]",
    'fn helper() -> &\'static str { "테스트 전용 도우미" }',
  ].join("\n");
  assert.deepEqual(inspect("src-tauri/src/example.rs", code), [4, 9]);
});

test("comments may hold Korean where a file can have comments", () => {
  assert.deepEqual(
    inspect("src-tauri/native/Example.swift", 'let a = "열기" // 여는 버튼\n// 설명\nlet b = 1'),
    [1],
  );
  assert.deepEqual(
    inspect("integrations/example/style.css", '/* 머리말 */\n.a::after{content:"더보기"}'),
    [2],
  );
});

test("a file may hold fewer Korean lines than its ceiling but never more", () => {
  const found = { "a.ts": [1, 2, 3], "b.rs": [4], "new.tsx": [9] };
  const { over, under } = compare(found, { "a.ts": 3, "b.rs": 2, "gone.ts": 5 });
  assert.deepEqual(
    over.map((item) => item.file),
    ["new.tsx"],
  );
  assert.deepEqual(under.map((item) => item.file).sort(), ["b.rs", "gone.ts"]);
});

test("Swift speechText accepts only fixed pairs with Korean confined to the last argument", () => {
  const code = [
    'finish(speechText(locale, "Say \\"yes\\"", "말하세요"))',
    "speechText(",
    '  locale, "Try again.",',
    '  "다시 시도하세요.")',
    'speechText(locale, "영어", "한국어")',
    'speechText("언어", "Open", "열기")',
    'speechText(locale, label, "열기")',
    'speechText(locale, "Open", "열기" + suffix)',
    'speechText(locale, "Open", "열기 \\(name)")',
    'speechText(locale, "Open", "열기"); log("로그")',
    'let example = "speechText(locale, \\"Open\\", \\"열기\\")"',
    'otherSpeechText(locale, "Open", "열기")',
    'speechText(locale, "Open", "열기", "추가")',
  ].join("\n");
  assert.deepEqual(
    inspect("src-tauri/native/Example.swift", code),
    [5, 6, 7, 8, 9, 10, 11, 12, 13],
  );
});

test("the default scan checks both app pages and skips public examples", async () => {
  const cwd = process.cwd();
  const dir = await mkdtemp(join(cwd, ".phone-guard-"));
  try {
    process.chdir(dir);
    await mkdir("desktop-ui/remote", { recursive: true });
    await mkdir("public");
    for (const path of [
      "desktop-ui/remote/index.html",
      "desktop-ui/index.html",
      "public/upgrade-notice.html",
    ])
      await writeFile(path, "<title>티투이</title>");
    assert.deepEqual(await scan(), {
      "desktop-ui/remote/index.html": [1],
      "desktop-ui/index.html": [1],
    });
  } finally {
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  }
});

test("a test name may not hold Korean while the values it expects may", () => {
  const code = [
    'test("저장 makes one original", () => {',
    '  assert.equal(label, "저장");',
    "});",
    "  it(`shows ${count}개`, () => {});",
    'describe.only("화면", () => {});',
    'test("saves once", () => assert.equal(title, "화면"));',
  ].join("\n");
  assert.deepEqual(koreanTestNames(code), [1, 4, 5]);
});
