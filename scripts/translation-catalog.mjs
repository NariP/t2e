import { readFile, writeFile } from "node:fs/promises";
import { split } from "./rust-test-code.mjs";
import { GENERATED, TEST, isFixedText, visitTranslations, walk } from "./translation-guard.mjs";

const target = "desktop-ui/src/lib/translation-catalog.generated.json";
const options = process.argv.slice(2);
const unknown = options.filter((option) => !["--check", "--write"].includes(option));
if (unknown.length || new Set(options).size > 1) {
  for (const option of unknown) console.error(`Unknown option: ${option}`);
  console.error("Use --check (the default) or --write.");
  process.exit(2);
}
const writes = options.includes("--write");

function literal(node) {
  return node.type === "StringLiteral" ? node.value : node.quasis[0].value.cooked;
}

function collectRust(file, source, sentences) {
  const { product, shape } = split(file, source);
  const constants = new Map();
  const definition = /\bconst\s+(\w+)\s*:\s*&(?:'static\s+)?str\s*=/gu;
  const value = /\s*"((?:[^"\\]|\\.)*)"/uy;
  for (const match of shape.matchAll(definition)) {
    value.lastIndex = match.index + match[0].length;
    const fixed = value.exec(product);
    if (fixed) constants.set(match[1], fixed[1]);
  }
  const translators = new Set(["Language::(?:text|fill)", "\\.\\s*(?:text|fill)"]);
  const alias = /\blet\s+(\w+)\s*=\s*\|[^|]+\|\s*\w+\.text\(/gu;
  for (const match of shape.matchAll(alias)) translators.add(`\\b${match[1]}`);
  const start = new RegExp(`(?:${[...translators].join("|")})\\s*\\(`, "gu");
  const argument =
    /\s*(?:(?:String::from|str::from)\(\s*)?(?:r(#+)?"([\s\S]*?)"\1|"((?:[^"\\]|\\.)*)"|(\w+))\s*(?:\)|\.\w+\(\))?\s*,/uy;
  for (const match of shape.matchAll(start)) {
    argument.lastIndex = match.index + match[0].length;
    const formatted = (offset) => /^\s*format\s*!\s*\(/u.test(shape.slice(offset));
    const offset = argument.lastIndex;
    const first = argument.exec(product);
    const fixed = first && (!first[4] || constants.has(first[4]));
    if (formatted(offset) || (fixed && formatted(argument.lastIndex))) {
      throw new Error(`${file}: use Language::fill with a fixed template and named values`);
    }
    if (!first) continue;
    if (first[4]) {
      if (constants.has(first[4])) sentences.add(JSON.parse(`"${constants.get(first[4])}"`));
    } else {
      sentences.add(first[2] ?? JSON.parse(`"${first[3]}"`));
    }
  }
}

function entries(sentences) {
  return Object.fromEntries(
    [...sentences]
      .sort()
      .map((sentence) => [
        sentence,
        [...new Set(Array.from(sentence.matchAll(/\{(\w+)\}/gu), (match) => match[1]))].sort(),
      ]),
  );
}

const screens = new Set();
const speech = await readFile("src-tauri/native/SpeechInput.swift", "utf8");
for (const [, sentence] of speech.matchAll(/speechText\(locale, "([^"]+)"/gu))
  screens.add(sentence);
const helper = new Set();
const bridge = new Set();
const core = new Set();
for (const root of ["desktop-ui/src", "addons", "integrations", "src-tauri/src"]) {
  for (const file of await walk(root)) {
    if (TEST.test(file) || GENERATED.test(file)) continue;
    if (file.endsWith(".rs") && root === "src-tauri/src") {
      collectRust(file, await readFile(file, "utf8"), core);
    } else if (/\.[cm]?[jt]sx?$/u.test(file)) {
      const sentences = root === "integrations" ? bridge : screens;
      visitTranslations(
        file,
        await readFile(file, "utf8"),
        ({ arguments: args }) => {
          if (args.length < 2 || !isFixedText(args[0]) || !isFixedText(args[1])) return;
          sentences.add(literal(args[0]));
          if (file.endsWith("/dev-servers.ts")) helper.add(literal(args[0]));
        },
        root === "integrations" ? ["text"] : ["t"],
      );
    }
  }
}
const subset = "integrations/agent-bridge/dev-servers.generated.json";
const keys = `${JSON.stringify([...helper].sort(), null, 2)}\n`;
if (writes) await writeFile(subset, keys);
else if ((await readFile(subset, "utf8")) !== keys)
  throw new Error("Stale dev server translations");
const json = `${JSON.stringify({ screens: entries(screens), bridge: entries(bridge), core: entries(core) }, null, 2)}\n`;
if (writes) await writeFile(target, json);
else if ((await readFile(target, "utf8").catch(() => null)) !== json) {
  console.error("Translation catalog is stale. Run node scripts/translation-catalog.mjs --write");
  process.exitCode = 1;
}
