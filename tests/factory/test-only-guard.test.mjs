import assert from "node:assert/strict";
import test from "node:test";
import { inTests, split } from "../../scripts/rust-test-code.mjs";
import {
  calledOnlyByTests,
  exportedOnlyForTests,
  judge,
  reachedOnlyByTests,
} from "../../scripts/test-only-guard.mjs";

const source = [
  "pub fn shipped() -> char { '{' }",
  'const TEXT: &str = "#[cfg(test)] mod fake {";',
  "// #[cfg(test)] fn commented() {}",
  "#[cfg(test)]",
  "pub fn helper<A, B>(a: A) -> B { todo!() }",
  '#[cfg(any(test, target_os = "macos"))]',
  "fn also_shipped() {}",
  "struct Host {",
  "    #[cfg(test)]",
  "    answer: Option<u8>,",
  "    app: u8,",
  "}",
  "#[cfg(test)]",
  "mod tests {",
  "    use super::*;",
  "    #[test]",
  "    fn works() { assert_eq!('}', '\"'); helper::<u8, u8>(1); }",
  "}",
  '#[tokio::test(flavor = "multi_thread")]',
  "async fn loose() {}",
  "fn last<'a>(text: &'a str) -> &'a str { text }",
].join("\n");
const has = (text, name) => new RegExp(`\\b${name}\\b`, "u").test(text);

test("Rust test code is what cfg(test) and test attributes mark, whatever comments and literals hold", () => {
  const { product, tests } = split("src/remote.rs", source);
  for (const name of ["shipped", "fake", "also_shipped", "app", "last"])
    assert.ok(has(product, name) && !has(tests, name), name);
  for (const name of ["helper", "answer", "works", "loose"])
    assert.ok(has(tests, name) && !has(product, name), name);
  assert.ok(!has(product, "commented") && !has(tests, "commented"));
  const whole = split("src/remote_tests.rs", "fn any() {}");
  assert.equal(whole.product, "");
  assert.ok(has(whole.tests, "any"));
  assert.ok(has(split("src/fixtures.rs", "#![cfg(test)]\nfn seeded() {}").tests, "seeded"));
});

test("a changed line counts as a test change only inside Rust test code", () => {
  assert.equal(inTests("src/remote.rs", source, [1, 7, 11, 21]), false);
  for (const line of [5, 10, 17, 20])
    assert.equal(inTests("src/remote.rs", source, [1, line]), true);
  assert.equal(inTests("src/remote_tests.rs", "fn any() {}", [1]), true);
});

const crate = {
  "src/git.rs": [
    "pub fn write_identity() {}",
    "pub fn clone_repo() { fetch() }",
    "fn fetch() {}",
    "pub fn shown() {}",
    "#[cfg(test)]",
    "pub fn seeded() { only_for_seeding() }",
    "pub fn only_for_seeding() {}",
    "pub fn forgotten() {}",
    "pub struct Guard;",
    "impl Drop for Guard { fn drop(&mut self) {} }",
    "impl Guard { pub fn release(self) {} }",
    '#[no_mangle] pub extern "C" fn overlay_ready() {}',
    "#[cfg(test)]",
    "mod fixtures;",
  ].join("\n"),
  "src/git/fixtures.rs": "pub fn repository() { super::write_identity() }",
  "src/main.rs": "fn main() { git::clone_repo(); generate_handler![git::shown] }",
  "src/git_tests.rs":
    "#[test] fn t() { write_identity(); seeded(); Guard.release(); overlay_ready() }",
};
const functions = (changed = {}) =>
  calledOnlyByTests({
    rust: new Map(Object.entries({ ...crate, ...changed })),
    tests: ["fn journey() { t2e::git::write_identity() }"],
    product: ['@_silgen_name("overlay_ready") func overlayReady()'],
  }).map((found) => found.key);

test("a product function is reported when product code never calls it", () => {
  assert.deepEqual(functions(), [
    "src/git.rs::forgotten",
    "src/git.rs::only_for_seeding",
    "src/git.rs::release",
    "src/git.rs::write_identity",
  ]);
  assert.deepEqual(
    functions({ "src/main.rs": "fn main() { git::clone_repo(); git::write_identity(); shown() }" }),
    ["src/git.rs::forgotten", "src/git.rs::only_for_seeding", "src/git.rs::release"],
  );
});

const tree = {
  "src-tauri/src/remote/http.rs": [
    'fn worker() { include_bytes!("../../../integrations/mobile/sw.js"); }',
    "#[cfg(test)]",
    'fn legacy() { include_str!("../../../integrations/mobile/index.html"); }',
  ].join("\n"),
  "integrations/mobile/index.html":
    '<script type="module" src="app.mjs"></script><link href="style.css">',
  "integrations/mobile/app.mjs": 'import "./dashboard.mjs"; const icon = "icon.png";',
  "integrations/mobile/dashboard.mjs": "",
  "integrations/mobile/style.css": "",
  "integrations/mobile/sw.js": "",
  "integrations/mobile/install.mjs": "",
  "integrations/mobile/package.json": "{}",
  "tests/kit/install.test.mjs":
    'import "../../integrations/mobile/install.mjs"; read("integrations/mobile/package.json");',
  "integrations/bridge/index.ts": 'import { run } from "./run.js";',
  "integrations/bridge/run.ts": "",
  "integrations/bridge/spare.ts": "",
  "integrations/bridge/src/main.rs": "fn main() {}",
  "scripts/build.mjs": 'build("integrations/bridge/index.ts")',
  "scripts/korean-guard-baseline.json": '{"integrations/mobile/app.mjs":3}',
  "README.md": "See integrations/mobile/index.html",
  "tests/bridge/run.test.mjs":
    'import "../../integrations/bridge/run.ts"; read("integrations/bridge/src/main.rs");',
};
const files = (changed = {}) => {
  const texts = new Map(Object.entries({ ...tree, ...changed }));
  return reachedOnlyByTests({ texts, paths: [...texts.keys(), "integrations/mobile/icon.png"] });
};

test("a source file is reported when only tests, or files only tests load, reach it", () => {
  assert.deepEqual(
    files().map((found) => found.key),
    [
      "integrations/mobile/app.mjs",
      "integrations/mobile/dashboard.mjs",
      "integrations/mobile/icon.png",
      "integrations/mobile/index.html",
      "integrations/mobile/install.mjs",
      "integrations/mobile/style.css",
    ],
  );
  assert.match(files().find((found) => found.key.endsWith("index.html")).by, /http\.rs/u);
  const served = files({
    "src-tauri/src/remote/http.rs":
      'fn page() { include_str!("../../../integrations/mobile/index.html"); }',
  });
  assert.deepEqual(
    served.map((found) => found.key),
    ["integrations/mobile/install.mjs"],
  );
});

test("an exception needs a reason and ends when product code uses the thing again or it is gone", () => {
  const found = [
    {
      key: "src/git.rs::write_identity",
      message: "src/git.rs::write_identity is called only by tests",
    },
  ];
  const reason = "The test app injects a fixed identity in place of the account screen.";
  assert.deepEqual(judge(found, {}), ["src/git.rs::write_identity is called only by tests"]);
  assert.deepEqual(judge(found, { "src/git.rs::write_identity": reason }), []);
  assert.match(judge(found, { "src/git.rs::write_identity": "for tests" })[0], /needs a reason/u);
  assert.match(
    judge(found, { "src/git.rs::write_identity": reason, "src/git.rs::gone": reason })[0],
    /src\/git\.rs::gone is called by product code again or gone/u,
  );
});

test("an export is reported when only tests use it or nothing does", () => {
  const texts = new Map([
    [
      "desktop-ui/src/lib/a.ts",
      [
        "export function shown() {}",
        "export function seam() {}",
        "export const unused = 1;",
        "export type Shape = { a: 1 };",
        "export function inside() {}",
        "inside();",
      ].join("\n"),
    ],
    ["desktop-ui/src/lib/b.ts", 'import { shown } from "./a";\nshown();\n'],
    ["addons/player/panel.html", "<script>window.started = start</script>"],
    ["addons/player/start.ts", "export function start() {}\n"],
    ["desktop-ui/tests/a.test.ts", 'import { seam } from "../src/lib/a.ts";\nseam();\n'],
    ["scripts/tool.mjs", "export function helper() {}\n"],
    ["integrations/kit/vendor/x.mjs", "export function vendored() {}\n"],
  ]);
  assert.deepEqual(
    exportedOnlyForTests({ texts }).map(({ message }) => message),
    [
      "desktop-ui/src/lib/a.ts::seam is exported only for tests",
      "desktop-ui/src/lib/a.ts::unused is exported but nothing uses it",
    ],
  );
});

test("a default export is reported when product code only takes other names from its file", () => {
  const screen = "export default function Panel() {}\nexport function Part() {}\n";
  const found = (user) =>
    exportedOnlyForTests({
      texts: new Map([
        ["desktop-ui/src/inbox/Panel.tsx", screen],
        ["desktop-ui/src/app.tsx", user],
        ["desktop-ui/tests/panel.test.ts", 'import Panel from "../src/inbox/Panel";'],
      ]),
    }).map(({ message }) => message);
  assert.deepEqual(found('import { Part } from "./inbox/Panel";\nPart();'), [
    "desktop-ui/src/inbox/Panel.tsx::Panel is exported only for tests",
  ]);
  for (const user of [
    'import Shown, { Part } from "./inbox/Panel";\nPart();',
    'import { default as Shown, Part } from "./inbox/Panel.tsx";\nPart();',
    'const Shown = lazy(() => import("./inbox/Panel"));\nPart();',
  ])
    assert.deepEqual(found(user), [], user);
});
