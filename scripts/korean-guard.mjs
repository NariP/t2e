import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseSync, traverse } from "@babel/core";
import { split } from "./rust-test-code.mjs";

const BASELINE = fileURLToPath(new URL("./korean-guard-baseline.json", import.meta.url));
const ROOTS = [
  "desktop-ui/src",
  "desktop-ui/remote",
  "desktop-ui/index.html",
  "src-tauri/src",
  "src-tauri/native",
  "integrations",
  "addons",
  "scripts",
];
const SKIPPED = /(?:^|\/)(?:node_modules|target|dist|gen|build|vendor|fixtures|\.out)\//u;
const TEST = /(?:\.test\.[a-z]+|_tests\.rs|\/tests\.rs|\/tests\/[^/]+|\/test_support\.rs)$/u;
const GENERATED = /(?:\.generated\.ts|\.d\.mts|\.d\.ts)$/u;
const SCRIPT = /\.(?:mjs|cjs|js|ts|tsx)$/u;
const MARKUP = /\.(?:swift|css|html)$/u;
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/u;
const TRANSLATORS = new Set(["t", "text"]);
const TEST_ROOTS = ["tests", "desktop-ui/tests", "addons", "integrations"];
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/u;
const TEST_TITLE =
  /^[ \t]*(?:test|it|describe)(?:\.[a-z]+)?\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/gmu;

export const ADVICE =
  "Korean text in code. Text the user sees goes through t(en, ko) in the UI or Language::text(en, ko) in Rust; text for the AI, names, errors and logs are written in English; Korean phrases to recognise belong in a language data file.";

const calleeName = (node) => node.name ?? (node.computed ? null : node.property?.name) ?? null;
const keyName = (node) => node.name ?? node.value ?? null;

function isTranslation(path, translators) {
  let child = path;
  for (let parent = path.parentPath; parent; parent = parent.parentPath) {
    if (parent.isCallExpression() && translators.has(calleeName(parent.node.callee)))
      return child.listKey !== "arguments" || child.key !== 0;
    if (parent.isObjectProperty() && keyName(parent.node.key) === "ko") return true;
    child = parent;
  }
  return false;
}

function translatorsOf(ast) {
  const names = new Set(TRANSLATORS);
  traverse(ast, {
    VariableDeclarator({ node }) {
      const isRenamed =
        node.id.type === "Identifier" &&
        node.init?.type === "CallExpression" &&
        calleeName(node.init.callee) === "useText";
      if (isRenamed) names.add(node.id.name);
    },
  });
  return names;
}

export function inspectScript(file, code) {
  const ast = parseSync(code, {
    filename: file,
    babelrc: false,
    configFile: false,
    parserOpts: {
      plugins: [
        ...(/\.tsx?$/u.test(file) ? ["typescript"] : []),
        ...(file.endsWith("x") ? ["jsx"] : []),
      ],
    },
  });
  const lines = new Set();
  const translators = translatorsOf(ast);
  const check = (path, text) => {
    if (HANGUL.test(text) && !isTranslation(path, translators)) lines.add(path.node.loc.start.line);
  };
  traverse(ast, {
    StringLiteral(path) {
      check(path, path.node.value);
    },
    TemplateElement(path) {
      check(path, path.node.value.raw);
    },
    JSXText(path) {
      check(path, path.node.value);
    },
    RegExpLiteral(path) {
      check(path, path.node.pattern);
    },
  });
  return [...lines].sort((a, b) => a - b);
}

function rustTokens(source) {
  const strings = [];
  const code = source.split("");
  const blank = (from, to) => {
    for (let i = from; i < to; i++) if (code[i] !== "\n") code[i] = " ";
  };
  let i = 0;
  while (i < source.length) {
    const two = source.slice(i, i + 2);
    if (two === "//") {
      const end = source.indexOf("\n", i);
      const stop = end < 0 ? source.length : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (two === "/*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end < 0 ? source.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    const raw = /^b?r(#*)"/u.exec(source.slice(i, i + 12));
    if (raw && !/[A-Za-z0-9_]/u.test(source[i - 1] ?? "")) {
      const close = `"${raw[1]}`;
      const end = source.indexOf(close, i + raw[0].length);
      const stop = end < 0 ? source.length : end + close.length;
      strings.push({ start: i, end: stop, text: source.slice(i, stop) });
      blank(i, stop);
      i = stop;
      continue;
    }
    if (source[i] === '"') {
      let j = i + 1;
      while (j < source.length && source[j] !== '"') j += source[j] === "\\" ? 2 : 1;
      const stop = Math.min(j + 1, source.length);
      strings.push({ start: i, end: stop, text: source.slice(i, stop) });
      blank(i, stop);
      i = stop;
      continue;
    }
    if (source[i] === "'") {
      const quoted = /^'(?:\\.[^']*|[^'\\])'/u.exec(source.slice(i, i + 12));
      if (quoted) {
        blank(i, i + quoted[0].length);
        i += quoted[0].length;
        continue;
      }
    }
    i += 1;
  }
  return { strings, code: code.join("") };
}

const OPEN = new Set(["(", "[", "{"]);
const CLOSE = new Set([")", "]", "}"]);
const RUST_TRANSLATOR = /\b(?:(?:stored_)?text|fill)\s*$/u;
const KOREAN_ARM = /\bLanguage::Korean\s*$/u;

function enclosedByTranslation(code, at) {
  let depth = 0;
  let armPossible = true;
  let isLaterArgument = false;
  const floor = Math.max(0, at - 6000);
  for (let i = at - 1; i >= floor; i--) {
    const ch = code[i];
    if (CLOSE.has(ch)) {
      depth += 1;
      continue;
    }
    if (OPEN.has(ch)) {
      if (depth > 0) {
        depth -= 1;
        continue;
      }
      if (ch === "(" && RUST_TRANSLATOR.test(code.slice(Math.max(0, i - 40), i)))
        return isLaterArgument;
      armPossible = true;
      isLaterArgument = false;
      continue;
    }
    if (depth > 0) continue;
    if (ch === "," || ch === ";") {
      armPossible = false;
      if (ch === ",") isLaterArgument = true;
      continue;
    }
    if (ch === ">" && code[i - 1] === "=" && armPossible) {
      if (KOREAN_ARM.test(code.slice(Math.max(0, i - 60), i - 1))) return true;
      armPossible = false;
    }
  }
  return false;
}

export function inspectRust(source, file = "example.rs") {
  const shipped = split(file, source).product;
  const { strings, code } = rustTokens(shipped);
  const lines = new Set();
  for (const string of strings) {
    if (!HANGUL.test(string.text) || enclosedByTranslation(code, string.start)) continue;
    lines.add(shipped.slice(0, string.start).split("\n").length);
  }
  return [...lines].sort((a, b) => a - b);
}

const SWIFT_LITERAL = /"(?:[^"\\\r\n]|\\["\\nrt0])*"/u;
const SPEECH_PAIR = new RegExp(
  String.raw`\bspeechText\s*\(\s*[A-Za-z_]\w*\s*,\s*(${SWIFT_LITERAL.source})\s*,\s*(${SWIFT_LITERAL.source})\s*\)`,
  "gu",
);

function swiftOutsideTranslations(source) {
  return source.replace(SPEECH_PAIR, (call, english, korean) => {
    if (HANGUL.test(english)) return call;
    return call.replace(korean, '""');
  });
}

export function inspectMarkup(file, source) {
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//gu, (block) => block.replace(/[^\n]/gu, " "))
    .replace(/<!--[\s\S]*?-->/gu, (block) => block.replace(/[^\n]/gu, " "));
  const lines = [];
  const content = file.endsWith(".swift")
    ? swiftOutsideTranslations(withoutComments)
    : withoutComments;
  for (const [index, line] of content.split("\n").entries()) {
    const code = file.endsWith(".swift") ? line.replace(/(^|\s)\/\/.*$/u, "") : line;
    if (HANGUL.test(code)) lines.push(index + 1);
  }
  return lines;
}

export function inspect(file, source) {
  if (file.endsWith(".rs")) return inspectRust(source, file);
  if (SCRIPT.test(file)) return inspectScript(file, source);
  return inspectMarkup(file, source);
}

async function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  if (dir.endsWith(".html")) return [dir];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (SKIPPED.test(`${path}/`)) continue;
    if (entry.isDirectory()) await walk(path, out);
    else out.push(path);
  }
  return out;
}

export async function scan(roots = ROOTS) {
  const found = {};
  for (const root of roots) {
    for (const file of await walk(root)) {
      const counted = file.endsWith(".rs") || SCRIPT.test(file) || MARKUP.test(file);
      if (!counted || TEST.test(file) || GENERATED.test(file)) continue;
      const lines = inspect(file, await readFile(file, "utf8"));
      if (lines.length) found[file] = lines;
    }
  }
  return found;
}

export function koreanTestNames(code) {
  const lines = [];
  for (const found of code.matchAll(TEST_TITLE))
    if (HANGUL.test(found[2])) lines.push(code.slice(0, found.index).split("\n").length);
  return lines;
}

export async function scanTestNames(roots = TEST_ROOTS) {
  const found = {};
  for (const root of roots) {
    for (const file of await walk(root)) {
      if (!TEST_FILE.test(file)) continue;
      const lines = koreanTestNames(await readFile(file, "utf8"));
      if (lines.length) found[file] = lines;
    }
  }
  return found;
}

export function compare(found, baseline) {
  const over = [];
  const under = [];
  for (const [file, lines] of Object.entries(found)) {
    const allowed = baseline[file] ?? 0;
    if (lines.length > allowed) over.push({ file, lines, allowed });
    if (lines.length < allowed) under.push({ file, count: lines.length, allowed });
  }
  for (const [file, allowed] of Object.entries(baseline)) {
    if (!(file in found) && allowed > 0) under.push({ file, count: 0, allowed });
  }
  return { over, under };
}

async function main() {
  const found = await scan();
  const counts = Object.fromEntries(
    Object.entries(found)
      .map(([file, lines]) => [file, lines.length])
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const summary = `${total} line(s) in ${Object.keys(counts).length} file(s)`;
  if (process.argv.includes("--record")) {
    await writeFile(BASELINE, `${JSON.stringify(counts, null, 2)}\n`);
    console.log(`Korean guard: recorded ${summary}.`);
    return;
  }
  const named = Object.entries(await scanTestNames());
  if (named.length) {
    for (const [file, lines] of named)
      console.error(`${file}: Korean in a test name (lines ${lines.join(", ")})`);
    console.error(
      "Test names are written in English. Korean belongs only in the values a test expects.",
    );
    process.exit(1);
  }
  const baseline = JSON.parse(await readFile(BASELINE, "utf8"));
  const { over, under } = compare(found, baseline);
  if (over.length) {
    for (const { file, lines, allowed } of over) {
      console.error(
        `${file}: ${lines.length} line(s) with Korean, ceiling ${allowed} (lines ${lines.slice(0, 12).join(", ")})`,
      );
    }
    console.error(ADVICE);
    process.exit(1);
  }
  if (process.argv.includes("--lower")) {
    await writeFile(BASELINE, `${JSON.stringify(counts, null, 2)}\n`);
    console.log(`Korean guard: ceilings lowered to ${summary}.`);
    return;
  }
  if (under.length) {
    for (const { file, count, allowed } of under) {
      console.error(`${file}: ${count} line(s) with Korean, ceiling still ${allowed}`);
    }
    console.error("Lower the ceilings with node scripts/korean-guard.mjs --lower.");
    process.exit(1);
  }
  console.log(`Korean guard: 0 problem(s). Still in code: ${summary}.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
