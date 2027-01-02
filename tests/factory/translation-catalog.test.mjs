import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const script = resolve("scripts/translation-catalog.mjs");
const file = "desktop-ui/src/lib/translation-catalog.generated.json";
const run = (cwd, ...args) =>
  spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });

test("catalog collects fixed translator calls once by area and checks freshness", (t) => {
  const dir = mkdtempSync(resolve(".catalog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function source(path, code) {
    const target = resolve(dir, path);
    mkdirSync(resolve(target, ".."), { recursive: true });
    writeFileSync(target, code);
  }
  source(
    "desktop-ui/src/lib/a.ts",
    `
    import {useText, currentText} from "./translation";
    const say = useText();
    t("Save","저장"); say("{n} of {total}", "{total} 중 {n}",{n,total});
    currentText()("Close","닫기"); const label = currentText(); label("Open","열기");
  `,
  );
  source("addons/a.ts", 't("Save","저장"); t("Add","추가")');
  source("integrations/alias.ts", 'import {text as say} from "./language"; say("Start","시작");');
  source("integrations/a.ts", 'text("Run","실행")');
  source("integrations/agent-bridge/src/dev-servers.ts", 'text("Serve","제공")');
  source(
    "src-tauri/src/a.rs",
    'const LABEL: &str = "Ready"; lang.text(LABEL,"준비"); lang.text("Done","완료"); lang.text(\n"Go",\n"이동",\n); lang.fill("Hello {name}", "안녕 {name}", &[("name",&name)]); #[cfg(test)] mod tests { x.text("Skip","제외"); }',
  );
  source("src-tauri/src/a_tests.rs", 'x.text("Skip","제외")');
  source(
    "src-tauri/native/SpeechInput.swift",
    'speechText(locale, "Speak now", "말씀하세요"); speechText(locale, "Save", "저장")',
  );
  source("desktop-ui/src/a.test.ts", 't("Skip","제외")');
  const write = run(dir, "--write");
  assert.equal(write.status, 0, write.stderr);
  assert.deepEqual(JSON.parse(readFileSync(resolve(dir, file), "utf8")), {
    screens: {
      Add: [],
      Close: [],
      Open: [],
      Save: [],
      "Speak now": [],
      "{n} of {total}": ["n", "total"],
    },
    bridge: { Run: [], Serve: [], Start: [] },
    core: { Ready: [], Done: [], Go: [], "Hello {name}": ["name"] },
  });
  assert.deepEqual(
    JSON.parse(
      readFileSync(resolve(dir, "integrations/agent-bridge/dev-servers.generated.json"), "utf8"),
    ),
    ["Serve"],
  );
  assert.equal(run(dir).status, 0);
  source("addons/a.ts", 't("Edit","수정")');
  const stale = run(dir, "--check");
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /--write/u);
  assert.equal(run(dir, "--write").status, 0);
  assert.equal(run(dir, "--check").status, 0);
});

test("an option the script does not know is refused before anything is read or written", (t) => {
  const dir = mkdtempSync(resolve(".catalog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const args of [["--wirte"], ["--write", "--fix"], ["--check", "--write"]]) {
    const refused = run(dir, ...args);
    assert.equal(refused.status, 2, args.join(" "));
    assert.match(refused.stderr, /^Use --check \(the default\) or --write\./mu, args.join(" "));
    assert.deepEqual(readdirSync(dir), [], args.join(" "));
  }
  assert.match(run(dir, "--wirte").stderr, /^Unknown option: --wirte$/mu);
  assert.match(run(dir, "--write", "--fix").stderr, /^Unknown option: --fix$/mu);
});

test("the checked-in catalog matches product sources", () => {
  const result = run(process.cwd(), "--check");
  assert.equal(result.status, 0, result.stderr);
});

test("Rust sentences require templates before interpolation", (t) => {
  const dir = mkdtempSync(resolve(".catalog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const folder of [
    "desktop-ui/src/lib",
    "addons",
    "integrations",
    "src-tauri/src",
    "src-tauri/native",
  ]) {
    mkdirSync(resolve(dir, folder), { recursive: true });
  }
  writeFileSync(resolve(dir, "src-tauri/native/SpeechInput.swift"), "");
  for (const source of [
    'lang.text(format!("Hi {name}"), format!("Hello {name}"));',
    'lang.text("Hi", format!("Hello {name}"));',
    'lang.text(\nformat! ("Hi {name}"), "Hi");',
  ]) {
    writeFileSync(resolve(dir, "src-tauri/src/a.rs"), source);
    const result = run(dir, "--write");
    assert.equal(result.status, 1, source);
    assert.match(result.stderr, /fixed template/u);
  }
});
