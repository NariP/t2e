import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync, traverse } from "@babel/core";

export const TEST_ROOTS = ["tests", "desktop-ui/tests"];
const COMPARISONS = new Set([
  "equal",
  "notEqual",
  "strictEqual",
  "notStrictEqual",
  "deepEqual",
  "notDeepEqual",
  "deepStrictEqual",
  "notDeepStrictEqual",
]);
const ELEMENT_CALLS = new Set(["querySelector", "closest", "getElementById", "byText"]);
const ELEMENT_FIELDS = new Set([
  "activeElement",
  "documentElement",
  "firstElementChild",
  "lastElementChild",
  "nextElementSibling",
  "parentElement",
  "previousElementSibling",
]);
const LIST_FIELDS = new Set(["children"]);
const LIST_STEPS = new Set(["filter", "slice", "reverse", "toReversed"]);
const ELEMENT_STEPS = new Set(["find", "findLast", "at", "pop", "shift"]);
const WAITERS = new Set(["find", "until", "waitFor"]);
const MESSAGE =
  "Comparing a DOM node makes Node print the whole page when the check fails, which can use up all memory. Compare a boolean or text, for example assert.ok(!node) or assert.ok(a === b).";

const DOCUMENT = /^(?:doc|document)$/u;

const fieldOrName = (node) => node.name ?? node.property?.name ?? "";
const fieldName = (node) => (node.computed ? null : node.property.name);

function returned(path) {
  if (!path?.isFunction()) return [];
  const body = path.get("body");
  if (!body.isBlockStatement()) return [body];
  return body
    .get("body")
    .filter((line) => line.isReturnStatement() && line.node.argument)
    .map((line) => line.get("argument"));
}

function kindOfBinding(path, seen) {
  const binding = path.scope.getBinding(path.node.name);
  if (!binding || seen.has(binding)) return null;
  const next = new Set(seen).add(binding);
  if (!binding.path.isVariableDeclarator()) return null;
  const init = binding.path.get("init");
  if (!init.node) return null;
  const id = binding.path.node.id;
  if (id.type === "Identifier") return kindOf(init, next);
  if (id.type === "ArrayPattern" && kindOf(init, next) === "list") return "element";
  return null;
}

function kindOfFunction(path, seen) {
  if (path.isFunction())
    return returned(path)
      .map((value) => kindOf(value, seen))
      .find(Boolean);
  if (!path.isIdentifier()) return null;
  const binding = path.scope.getBinding(path.node.name);
  if (!binding || seen.has(binding)) return null;
  const next = new Set(seen).add(binding);
  if (binding.path.isFunctionDeclaration()) return kindOfFunction(binding.path, next);
  if (binding.path.isVariableDeclarator()) return kindOfFunction(binding.path.get("init"), next);
  return null;
}

function kindOfCall(path, seen) {
  const callee = path.get("callee");
  const first = path.get("arguments")[0];
  if (callee.isIdentifier()) {
    if (ELEMENT_CALLS.has(callee.node.name)) return "element";
    if (WAITERS.has(callee.node.name) && first) return kindOfFunction(first, seen);
    return kindOfFunction(callee, seen);
  }
  if (!callee.isMemberExpression() && !callee.isOptionalMemberExpression()) return null;
  const name = fieldName(callee.node);
  if (ELEMENT_CALLS.has(name)) return "element";
  if (name === "querySelectorAll") return "list";
  if (name === "from" && first)
    return path.node.arguments.length === 1 ? kindOf(first, seen) : null;
  const owner = kindOf(callee.get("object"), seen);
  if (owner === "list" && LIST_STEPS.has(name)) return "list";
  if (owner === "list" && ELEMENT_STEPS.has(name)) return "element";
  if (WAITERS.has(name) && first) return kindOfFunction(first, seen);
  return null;
}

function kindOf(path, seen = new Set()) {
  if (!path?.node) return null;
  if (path.isAwaitExpression()) return kindOf(path.get("argument"), seen);
  if (path.isTSNonNullExpression() || path.isTSAsExpression() || path.isParenthesizedExpression())
    return kindOf(path.get("expression"), seen);
  if (path.isLogicalExpression({ operator: "&&" })) return kindOf(path.get("right"), seen);
  if (path.isLogicalExpression())
    return kindOf(path.get("right"), seen) ?? kindOf(path.get("left"), seen);
  if (path.isConditionalExpression())
    return kindOf(path.get("consequent"), seen) ?? kindOf(path.get("alternate"), seen);
  if (path.isIdentifier()) return kindOfBinding(path, seen);
  if (path.isCallExpression() || path.isOptionalCallExpression()) return kindOfCall(path, seen);
  if (path.isArrayExpression()) {
    const found = path
      .get("elements")
      .some((item) => kindOf(item.isSpreadElement() ? item.get("argument") : item, seen));
    return found ? "list" : null;
  }
  if (path.isMemberExpression() || path.isOptionalMemberExpression()) {
    const name = fieldName(path.node);
    if (ELEMENT_FIELDS.has(name)) return "element";
    if (name === "body" && DOCUMENT.test(fieldOrName(path.node.object))) return "element";
    if (LIST_FIELDS.has(name)) return "list";
    if (path.node.computed && kindOf(path.get("object"), seen) === "list") return "element";
  }
  return null;
}

export function inspectDomAssertions(file, code) {
  const ast = parseSync(code, {
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["typescript", ...(file.endsWith("x") ? ["jsx"] : [])] },
  });
  const problems = [];
  traverse(ast, {
    CallExpression(path) {
      const callee = path.node.callee;
      if (callee.type !== "MemberExpression" || callee.object.name !== "assert") return;
      if (!COMPARISONS.has(fieldName(callee))) return;
      const compared = path.get("arguments").slice(0, 2);
      if (!compared.some((value) => kindOf(value))) return;
      problems.push({ file, line: path.node.loc.start.line, message: MESSAGE });
    },
  });
  return problems;
}

export async function inspectTestAssertions(roots = TEST_ROOTS) {
  const problems = [];
  for (const root of roots) {
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(?:mjs|js|tsx?)$/u.test(entry.name)) continue;
      const path = join(entry.parentPath, entry.name);
      problems.push(...inspectDomAssertions(relative(".", path), await readFile(path, "utf8")));
    }
  }
  return problems;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const problems = await inspectTestAssertions();
  for (const p of problems) console.error(`${p.file}:${p.line} ${p.message}`);
  console.log(`DOM assertion guard: ${problems.length} problem(s).`);
  if (problems.length) process.exitCode = 1;
}
