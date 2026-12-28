import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync, traverse } from "@babel/core";

const ROOTS = ["desktop-ui/src", "addons", "integrations/agent-bridge"];
const SKIPPED = /(?:^|\/)(?:node_modules|target|dist|gen|build|vendor|fixtures|\.out)\//u;
export const TEST = /(?:\.(?:test|spec)\.[a-z]+$|(?:^|\/)(?:tests|__tests__)\/)/u;
export const GENERATED = /(?:\.generated\.ts|\.d\.mts|\.d\.ts)$/u;
const SCRIPT = /\.tsx?$/u;
const CONVENTIONAL = ["t", "text"];
const TRANSLATION_TYPE = "Text";
const LANGUAGE_MODULE = /(?:^|\/)language(?:\.[cm]?ts)?$/u;

export const ADVICE =
  'A translation call takes fixed text: put the changing parts in as named values, e.g. t("{count} items", "... {count} ...", { count }).';

function isTextType(annotation) {
  const type = annotation?.typeAnnotation;
  return (
    type?.type === "TSTypeReference" &&
    type.typeName.type === "Identifier" &&
    type.typeName.name === TRANSLATION_TYPE
  );
}

export function isFixedText(node) {
  if (node.type === "StringLiteral") return true;
  return node.type === "TemplateLiteral" && node.expressions.length === 0;
}

function translatorsOf(ast) {
  const factories = new Set(["useText", "currentText", "textFor"]);
  const names = new Set();
  const typed = new Set();
  let knowsTranslation = false;
  traverse(ast, {
    ImportSpecifier({ node, parent }) {
      const imported = node.imported.name ?? node.imported.value;
      const isBridgeTranslator = imported === "text" && LANGUAGE_MODULE.test(parent.source.value);
      if (isBridgeTranslator) names.add(node.local.name);
      if (factories.has(imported)) factories.add(node.local.name);
      if (factories.has(imported) || imported === TRANSLATION_TYPE || isBridgeTranslator)
        knowsTranslation = true;
    },
    VariableDeclarator({ node }) {
      const isFromUseText =
        node.id.type === "Identifier" &&
        node.init?.type === "CallExpression" &&
        node.init.callee.type === "Identifier" &&
        factories.has(node.init.callee.name);
      if (isFromUseText) names.add(node.id.name);
    },
    TSTypeAliasDeclaration({ node }) {
      if (node.id.name === TRANSLATION_TYPE) knowsTranslation = true;
    },
    Identifier({ node }) {
      if (isTextType(node.typeAnnotation)) typed.add(node.name);
    },
    TSPropertySignature({ node }) {
      if (node.key.type === "Identifier" && isTextType(node.typeAnnotation))
        typed.add(node.key.name);
    },
  });
  if (knowsTranslation) for (const name of [...CONVENTIONAL, ...typed]) names.add(name);
  return { names, factories };
}

function parse(file, code) {
  return parseSync(code, {
    filename: file,
    babelrc: false,
    configFile: false,
    parserOpts: {
      plugins: [
        ...(/\.[cm]?tsx?$/u.test(file) ? ["typescript"] : []),
        ...(file.endsWith("x") ? ["jsx"] : []),
      ],
    },
  });
}

export function visitTranslations(file, code, visit, direct = []) {
  const ast = parse(file, code);
  const { names, factories } = translatorsOf(ast);
  for (const name of direct) names.add(name);
  const check = ({ node }) => {
    const { callee } = node;
    if (callee.type === "Identifier" && names.has(callee.name)) visit(node);
    else if (callee.type === "CallExpression" && factories.has(callee.callee.name)) visit(node);
  };
  traverse(ast, { CallExpression: check, OptionalCallExpression: check });
}

export function inspect(file, code) {
  const problems = [];
  visitTranslations(file, code, (node) => {
    const [first, second] = node.arguments;
    const isSpread = first?.type === "SpreadElement" || second?.type === "SpreadElement";
    if (!isSpread && node.arguments.length < 2) return;
    if (isSpread || !isFixedText(first) || !isFixedText(second))
      problems.push({ line: node.loc.start.line });
  });
  return problems;
}

export async function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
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
      if (!SCRIPT.test(file) || TEST.test(file) || GENERATED.test(file)) continue;
      const problems = inspect(file, await readFile(file, "utf8"));
      if (problems.length) found[file] = problems;
    }
  }
  return found;
}

export function report(found) {
  const lines = [];
  let problems = 0;
  for (const [file, list] of Object.entries(found)) {
    for (const { line } of list) {
      lines.push(`${file}:${line}`);
      problems += 1;
    }
  }
  if (problems) lines.push(ADVICE);
  lines.push(`Translation guard: ${problems} problem(s).`);
  return { problems, lines };
}

async function main() {
  const { problems, lines } = report(await scan());
  for (const line of lines.slice(0, -1)) console.error(line);
  console.log(lines.at(-1));
  if (problems) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
