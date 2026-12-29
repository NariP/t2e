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
  return ast;
}

const visible = new Set([
  "aria-label",
  "aria-description",
  "aria-valuetext",
  "title",
  "placeholder",
  "alt",
  "label",
  "description",
]);

function languageTest(path) {
  const node = path.node;
  if (path.isBinaryExpression() && ["==", "===", "!=", "!=="].includes(node.operator)) {
    return [node.left, node.right].some((side) => ["ko", "en"].includes(side.value));
  }
  if (path.isIdentifier()) {
    if (/^(?:ko|isKorean|isEnglish|isKo|isEn)$/iu.test(node.name)) return true;
    const binding = path.scope.getBinding(node.name);
    if (binding?.path.isVariableDeclarator() && binding.path.get("init").isBinaryExpression())
      return languageTest(binding.path.get("init"));
  }
  return path.isMemberExpression() && node.property.name === "ko";
}

function inspectScreen(ast, problems) {
  const check = (node) => {
    if (node && /\p{L}/u.test(node.value.cooked ?? node.value))
      problems.push({ line: node.loc.start.line });
  };
  const checkLiteral = (node) => {
    if (node?.type === "StringLiteral") check(node);
    if (node?.type === "TemplateLiteral" && !node.expressions.length) check(node.quasis[0]);
    if (node?.type === "TSAsExpression" && node.typeAnnotation.typeName?.name !== "const")
      checkLiteral(node.expression);
  };
  const checkChoice = (path, left, right) => {
    if (!left || !right) return;
    const params = path.getFunctionParent()?.node.params ?? [];
    const forwardsParameters =
      params.length >= 2 &&
      [left, right].every(
        (arm) => arm.type === "Identifier" && params.some((param) => param.name === arm.name),
      );
    const flag = path.get("test");
    const localFlag =
      flag.isIdentifier() && /^(?:is)?(?:korean|english|ko|en)$/iu.test(flag.node.name);
    if (!languageTest(flag) && !(localFlag && forwardsParameters)) return;
    if (isFixedText(left) && isFixedText(right)) {
      if ([left, right].every((arm) => /^[a-z]{2}-[A-Z]{2}$/u.test(arm.value))) return;
    } else if (!forwardsParameters) return;
    problems.push({ line: path.node.loc.start.line });
  };
  const returned = (node) => {
    const statement = node?.type === "BlockStatement" ? node.body[0] : node;
    return statement?.type === "ReturnStatement" ? statement.argument : undefined;
  };
  traverse(ast, {
    JSXText({ node }) {
      check(node);
    },
    JSXAttribute({ node }) {
      if (!visible.has(node.name.name)) return;
      const value = node.value;
      const literal = value?.type === "JSXExpressionContainer" ? value.expression : value;
      checkLiteral(literal);
    },
    JSXExpressionContainer({ node, parent }) {
      if (parent.type !== "JSXAttribute") checkLiteral(node.expression);
    },
    ConditionalExpression(path) {
      checkChoice(path, path.node.consequent, path.node.alternate);
    },
    IfStatement(path) {
      const other = path.node.alternate ?? path.getNextSibling()?.node;
      checkChoice(path, returned(path.node.consequent), returned(other));
    },
  });
}

export function inspect(file, code) {
  const problems = [];
  const ast = visitTranslations(file, code, (node) => {
    const [first, second] = node.arguments;
    const isSpread = first?.type === "SpreadElement" || second?.type === "SpreadElement";
    if (!isSpread && node.arguments.length < 2) return;
    if (isSpread || !isFixedText(first) || !isFixedText(second))
      problems.push({ line: node.loc.start.line });
  });
  if (file.startsWith("desktop-ui/src/") && !file.endsWith("/lib/translation.ts")) {
    inspectScreen(ast, problems);
  }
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
