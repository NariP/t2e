import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync, traverse } from "@babel/core";

import { cssProblems } from "./desktop-css.mjs";

const ROOT = "desktop-ui/src";
const ADDONS = "addons";
const ADDON_NAMES = /youtube/giu;
export const THEME_FILE = "theme.css";
const COLOR_FILES = {
  "features/organizations/policy.ts":
    "organization colors are user data saved as hex and edited with a color input",
  "../../addons/youtube-player/ui/page-scripts.ts":
    "a style injected into the video site's own page, outside the app theme",
};
const NAMED_COLORS = new Set(
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(
    " ",
  ),
);
const HEX = /(?<![\w&/-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/giu;
const COLOR_FUNCTION = /(?<![\w-])(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color)\(/giu;
const PALETTE =
  "(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|mauve|olive|mist|taupe)-\\d{2,3}";
const TAILWIND_COLOR = new RegExp(
  `(?<![\\w-])(?:[\\w-]+:)*(?:bg|text|border(?:-[xytrbls])?|ring(?:-offset)?|fill|stroke|from|via|to|outline|shadow|inset-shadow|drop-shadow|decoration|divide|accent|caret|placeholder)-(?:white|black|${PALETTE}|\\[(?:#|(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color)\\()[^\\]]*\\])(?:\\/[\\w.\\[\\]]+)?(?![\\w-])`,
  "gu",
);
const COLOR_KEY =
  /^(?:color|background|backgroundColor|fill|stroke|fillStyle|strokeStyle|shadowColor|borderColor|outlineColor|stopColor|floodColor|lightingColor|caretColor|accentColor|textDecorationColor|boxShadow|textShadow|border|outline|theme)$/u;
const COMPONENT = /^(use[A-Z0-9]|[A-Z])/;
const EFFECT_FILES = new Set([
  "lib/use-event.ts",
  "lib/signals.ts",
  "lib/stored.ts",
  "lib/use-now.ts",
  "lib/jank-probe.ts",
  "lib/draft-storage.ts",
  "lib/inbox-store.ts",
  "lib/workspace-store.ts",
  "lib/records.ts",
  "lib/bots.ts",
  "lib/use-deployment-refresh.ts",
  "components/use-chat-viewport.ts",
  "components/browser-workspace.tsx",
  "components/bot-avatar.tsx",
  "components/remote-settings.tsx",
  "../../addons/youtube-player/ui/panel.tsx",
  "components/simulator-panel.tsx",
]);
const RAW_FIELDS = {
  textarea: "Use Textarea from components/ui/input.",
  input:
    "Use the components/ui parts: Input, Checkbox, RadioGroup, Slider, DatePicker, FileButton.",
  select: "Use Select from components/ui/select.",
  button: "Use Button, MenuButton, Item or Pressable from components/ui.",
};

export const ERROR_BUDGET = { raw: 32, silent: 6 };
const ERROR_HOME = "lib/error-text.ts";
const ERROR_NAME = /^(?:e|err|error|reason|cause|ex|exception|failure)$/u;
const SETTLE = new Set(["attempt", "attemptSync"]);

function bare(node) {
  let n = node;
  while (n && ["TSAsExpression", "TSNonNullExpression", "ParenthesizedExpression"].includes(n.type))
    n = n.expression;
  return n;
}
const isErrorName = (node) => bare(node)?.type === "Identifier" && ERROR_NAME.test(bare(node).name);
const isFunction = (node) =>
  node?.type === "ArrowFunctionExpression" || node?.type === "FunctionExpression";
function quiet(fn) {
  if (!isFunction(fn)) return false;
  const body = fn.body;
  if (body.type === "BlockStatement") return body.body.length === 0;
  return (
    body.type === "NullLiteral" ||
    (body.type === "Identifier" && body.name === "undefined") ||
    (body.type === "UnaryExpression" && body.operator === "void")
  );
}
function failureHandlers(call) {
  const callee = call.callee;
  const method =
    callee.type === "MemberExpression" && !callee.computed ? callee.property.name : null;
  if (method === "catch") return [call.arguments[0]];
  if (method === "then") return [call.arguments[1]];
  if (callee.type === "Identifier" && SETTLE.has(callee.name)) return [call.arguments[1]];
  return [];
}
function inFailure(path) {
  for (let p = path; p.parentPath; p = p.parentPath) {
    const parent = p.parentPath;
    if (parent.isCatchClause() && p.node === parent.node.body) return true;
    if (parent.isCallExpression() && failureHandlers(parent.node).includes(p.node)) return true;
  }
  return false;
}
function toastCall(path) {
  const callee = path.node.callee;
  if (callee.type !== "Identifier" || callee.name !== "notify") return false;
  const binding = path.scope.getBinding("notify");
  return (
    binding?.kind === "module" &&
    /(?:^|\/)ui\/toast$/u.test(binding.path.parentPath.node.source.value)
  );
}
const isErrorKind = (options) =>
  options?.type === "ObjectExpression" &&
  options.properties.some(
    (p) =>
      p.type === "ObjectProperty" &&
      keyName(p.key) === "kind" &&
      p.value.type === "StringLiteral" &&
      p.value.value === "error",
  );

export function tallyErrors(file, code) {
  const raw = [];
  const silent = [];
  if (file === ERROR_HOME) return { raw, silent };
  const ast = parseSync(code, {
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
  });
  const at = (list, node) => list.push({ file, line: node.loc.start.line });
  traverse(ast, {
    CallExpression(p) {
      const { callee, arguments: args } = p.node;
      if (callee.type === "Identifier" && callee.name === "String" && isErrorName(args[0]))
        at(raw, p.node);
      if (
        callee.type === "MemberExpression" &&
        !callee.computed &&
        callee.property.name === "toString" &&
        isErrorName(callee.object)
      )
        at(raw, p.node);
      if (failureHandlers(p.node).some(quiet)) at(silent, p.node);
    },
    MemberExpression(p) {
      if (!p.node.computed && p.node.property.name === "message" && isErrorName(p.node.object))
        at(raw, p.node);
    },
    TemplateLiteral(p) {
      for (const expression of p.node.expressions) if (isErrorName(expression)) at(raw, expression);
    },
    CatchClause(p) {
      if (p.node.body.body.length === 0) at(silent, p.node);
    },
  });
  return { raw, silent };
}

export function errorBudgetProblems(tally, budget = ERROR_BUDGET) {
  const problems = [];
  if (tally.raw.length > budget.raw)
    problems.push({
      file: "(error budget)",
      line: 0,
      message: `raw error renderings rose to ${tally.raw.length} (budget ${budget.raw}): show errorText/ErrorLine from lib/error-text.ts and components/ui/error-line.tsx`,
    });
  if (tally.silent.length > budget.silent)
    problems.push({
      file: "(error budget)",
      line: 0,
      message: `silent error swallows rose to ${tally.silent.length} (budget ${budget.silent}): show the failure or name the intent with ignoreOptional/optionalRead`,
    });
  return problems;
}

function owner(path) {
  const fn = path.getFunctionParent();
  if (!fn) return null;
  if (fn.node.id?.name) return fn.node.id.name;
  let p = fn.parentPath;
  if (p?.isCallExpression()) p = p.parentPath;
  return p?.isVariableDeclarator() && p.node.id.type === "Identifier" ? p.node.id.name : null;
}

export const SHARED_UI_BUDGET = { alert: 13, locale: 4, clipboard: 1 };
const sharedUi = { alert: "ErrorLine", locale: "lib/format.ts", clipboard: "CopyButton" };
export function sharedUiBudgetProblems(totals) {
  return Object.entries(SHARED_UI_BUDGET).flatMap(([name, limit]) =>
    totals[name] > limit
      ? [
          {
            file: "(shared UI budget)",
            line: 0,
            message: `direct ${name} usage rose to ${totals[name]} (budget ${limit}): use ${sharedUi[name]}`,
          },
        ]
      : [],
  );
}

function propertyName(node) {
  return node.computed ? node.property.value : node.property.name;
}

function countLocale(node, totals) {
  const member = bare(node.callee);
  if (member.property && /^toLocale(?:Date|Time)?String$/u.test(propertyName(member)))
    totals.locale++;
}

export function inspectSource(file, code, totals = { alert: 0, locale: 0, clipboard: 0 }) {
  const problems = [];
  const ui = file.startsWith("components/ui/");
  const report = (node, message) => problems.push({ file, line: node.loc.start.line, message });
  const ast = parseSync(code, {
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
  });
  traverse(ast, {
    JSXAttribute({ node }) {
      if (node.name.name !== "role") return;
      const value =
        node.value?.type === "JSXExpressionContainer" ? bare(node.value.expression) : node.value;
      if (value?.value === "alert") totals.alert++;
    },
    "MemberExpression|OptionalMemberExpression"({ node }) {
      if (propertyName(node) !== "clipboard") return;
      const target = bare(node.object);
      if (target.name === "navigator" || target.property?.name === "navigator") totals.clipboard++;
    },
    OptionalCallExpression({ node }) {
      countLocale(node, totals);
    },
    TryStatement(p) {
      const name = owner(p);
      if (name && COMPONENT.test(name))
        report(p.node, `try inside ${name}: use attempt/attemptSync from lib/attempt.ts`);
    },
    ImportDeclaration(p) {
      const source = p.node.source.value;
      if (!ui && (source === "sonner" || source === "radix-ui" || source.startsWith("@radix-ui/")))
        report(p.node, `${source} is used only through the components/ui wrappers`);
    },
    Identifier(p) {
      if (file === "lib/stored.ts") return;
      if (!["localStorage", "sessionStorage"].includes(p.node.name)) return;
      if (p.scope.hasBinding(p.node.name) || !p.isReferencedIdentifier()) return;
      report(p.node, `${p.node.name}: use readStored/writeStored/useStored from lib/stored.ts`);
    },
    CallExpression(p) {
      countLocale(p.node, totals);
      const callee = p.node.callee;
      const first = p.node.arguments[0];
      if (toastCall(p) && inFailure(p) && !isErrorKind(p.node.arguments[1]))
        report(
          p.node,
          "notify inside a failure handler must be an error toast: use notifyFailure from components/ui/toast",
        );
      if (
        file !== "lib/session-git.ts" &&
        callee.type === "Identifier" &&
        ["call", "poll", "invoke"].includes(callee.name) &&
        first?.type === "StringLiteral" &&
        first.value === "session_git"
      )
        report(p.node, "session_git is read only through useSessionGit in lib/session-git.ts");
      if (EFFECT_FILES.has(file)) return;
      const member = callee.type === "MemberExpression" && !callee.computed ? callee : null;
      const method = member?.property.name;
      if (
        method === "addEventListener" &&
        member.object.type === "Identifier" &&
        ["window", "document"].includes(member.object.name)
      )
        report(p.node, "window/document events go through useWindowEvent/useDocumentEvent");
      if (method === "dispatchEvent") report(p.node, "screen signals go through lib/signals.ts");
      if (callee.type === "Identifier" && callee.name === "setInterval")
        report(p.node, "repeating timers go through useInterval/useVisibleInterval/useNow");
    },
    JSXOpeningElement(p) {
      if (ui || p.node.name.type !== "JSXIdentifier") return;
      const hint = RAW_FIELDS[p.node.name.name];
      if (hint) report(p.node, `<${p.node.name.name}>: ${hint}`);
    },
  });
  return problems;
}

const lineAt = (code, index) => code.slice(0, index).split("\n").length;

function literalsIn(text) {
  const found = [];
  for (const m of text.matchAll(HEX)) found.push({ index: m.index, literal: m[0] });
  for (const m of text.matchAll(COLOR_FUNCTION)) found.push({ index: m.index, literal: m[0] });
  return found;
}

function namedIn(value) {
  const words = value
    .replace(/url\([^)]*\)/gu, " ")
    .replace(/(["'])(?:(?!\1).)*\1/gu, " ")
    .replace(/--[\w-]+/gu, " ")
    .match(/(?<![\w-])[a-z]+(?![\w-])/giu);
  return (words ?? []).filter((w) => NAMED_COLORS.has(w.toLowerCase()));
}

function inspectStyles(file, code) {
  const problems = [];
  const report = (index, literal) =>
    problems.push({
      file,
      line: lineAt(code, index),
      message: `color literal ${literal}: use a token from ${THEME_FILE}`,
    });
  const text = code.replace(/\/\*[\s\S]*?\*\//gu, (c) => c.replace(/[^\n]/gu, " "));
  for (const m of text.matchAll(/(?<=[{;}]\s*)(-{0,2}[\w-]+)\s*:([^;{}]*)(?=[;}])/gu)) {
    const start = m.index + m[0].length - m[2].length;
    for (const hit of literalsIn(m[2])) report(start + hit.index, hit.literal);
    for (const word of namedIn(m[2])) report(start, word);
  }
  return problems;
}

function keyName(node) {
  if (!node) return null;
  if (node.type === "Identifier") return node.name;
  if (node.type === "StringLiteral") return node.value;
  if (node.type === "JSXIdentifier") return node.name;
  if (node.type === "MemberExpression" && !node.computed) return node.property.name;
  return null;
}

function colorContext(p) {
  const parent = p.parentPath;
  if (parent.isObjectProperty() && parent.node.value === p.node) return keyName(parent.node.key);
  if (parent.isAssignmentExpression() && parent.node.right === p.node)
    return keyName(parent.node.left);
  if (parent.isJSXAttribute()) return keyName(parent.node.name);
  return null;
}

function inspectScript(file, code) {
  const problems = [];
  const report = (node, literal) =>
    problems.push({
      file,
      line: node.loc.start.line,
      message: `color literal ${literal}: use a token from ${THEME_FILE}`,
    });
  const ast = parseSync(code, {
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
  });
  const scan = (node, text, p) => {
    for (const hit of literalsIn(text)) report(node, hit.literal);
    for (const m of text.matchAll(TAILWIND_COLOR)) report(node, m[0]);
    const key = p && colorContext(p);
    if (key && COLOR_KEY.test(key) && NAMED_COLORS.has(text.trim().toLowerCase()))
      report(node, text.trim());
  };
  traverse(ast, {
    StringLiteral(p) {
      if (p.parentPath.isImportDeclaration() || p.parentPath.isExportDeclaration()) return;
      scan(p.node, p.node.value, p);
    },
    TemplateElement(p) {
      scan(p.node, p.node.value.cooked ?? p.node.value.raw, null);
    },
    JSXText(p) {
      for (const m of p.node.value.matchAll(TAILWIND_COLOR)) report(p.node, m[0]);
    },
  });
  return problems;
}

export function inspectColors(file, code) {
  if (file === THEME_FILE || COLOR_FILES[file]) return [];
  return file.endsWith(".css") ? inspectStyles(file, code) : inspectScript(file, code);
}

export function themeBlocks(code) {
  const blocks = new Map();
  for (const m of code.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const names = new Set([...m[2].matchAll(/(--[\w-]+)\s*:/gu)].map((d) => d[1]));
    if (names.size) blocks.set(m[1].trim(), names);
  }
  return blocks;
}

const CLASS_CALLS = new Set(["cn", "clsx", "cx"]);
const CLASS_FILES = new Set([
  "components/connector-account.tsx",
  "components/notification-inbox.tsx",
  "components/provider-balances.tsx",
]);
const HOOK_CLASSES = {
  "addon-script": "tests/desktop/addon-jobs.test.mjs reads job output through it",
  "chat-addon-block": "tests/desktop/addon-blocks.test.mjs finds the block through it",
};
const BARE_LAYOUT = new Set(["form", "ul", "ol", "dl", "fieldset", "Label"]);
const TAILWIND_MARKER = /^(?:group|peer)(?:\/[\w-]+)?$/u;

export const classScope = (file) =>
  file.endsWith(".tsx") && (file.startsWith("features/") || CLASS_FILES.has(file));

function classStrings(node, add) {
  if (!node) return;
  switch (node.type) {
    case "StringLiteral":
      add(node, node.value, false, false);
      return;
    case "TemplateLiteral":
      node.quasis.forEach((q, i) =>
        add(q, q.value.cooked ?? q.value.raw, i > 0, i < node.quasis.length - 1),
      );
      for (const e of node.expressions) classStrings(e, add);
      return;
    case "JSXExpressionContainer":
      classStrings(node.expression, add);
      return;
    case "ConditionalExpression":
      classStrings(node.consequent, add);
      classStrings(node.alternate, add);
      return;
    case "LogicalExpression":
      if (node.operator !== "&&") classStrings(node.left, add);
      classStrings(node.right, add);
      return;
    case "ArrayExpression":
      for (const e of node.elements) classStrings(e, add);
      return;
    case "ObjectExpression":
      for (const prop of node.properties)
        if (prop.type === "ObjectProperty" && !prop.computed)
          classStrings(prop.key.type === "Identifier" ? null : prop.key, add);
      return;
    case "CallExpression":
      if (node.callee.type === "Identifier" && CLASS_CALLS.has(node.callee.name))
        for (const a of node.arguments) classStrings(a, add);
      return;
  }
}

function variantStrings(node, add) {
  if (!node) return;
  if (node.type === "ObjectExpression")
    for (const prop of node.properties)
      if (prop.type === "ObjectProperty") variantStrings(prop.value, add);
  if (node.type === "ArrayExpression") for (const e of node.elements) variantStrings(e, add);
  if (node.type === "StringLiteral" || node.type === "TemplateLiteral") classStrings(node, add);
}

export function classTokens(code) {
  const uses = [];
  const add = (node, text, openStart, openEnd) => {
    const parts = text.split(/\s+/u);
    parts.forEach((token, i) => {
      if (!token) return;
      if (i === 0 && openStart) return;
      if (i === parts.length - 1 && openEnd) return;
      uses.push({ line: node.loc.start.line, token });
    });
  };
  const ast = parseSync(code, {
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
  });
  traverse(ast, {
    JSXAttribute(p) {
      if (["className", "class"].includes(p.node.name.name)) classStrings(p.node.value, add);
    },
    CallExpression(p) {
      const callee = p.node.callee;
      if (callee.type !== "Identifier") return;
      if (callee.name === "cva") {
        classStrings(p.node.arguments[0], add);
        variantStrings(p.node.arguments[1], add);
      } else if (
        CLASS_CALLS.has(callee.name) &&
        !p.findParent((a) => a.isJSXAttribute() || a.isCallExpression())
      )
        classStrings(p.node, add);
    },
  });
  return uses;
}

export function stylesheetClasses(code) {
  const selectors = code
    .replace(/\/\*[\s\S]*?\*\//gu, " ")
    .replace(/(["'])(?:(?!\1)[^\\]|\\.)*\1/gu, " ")
    .replace(/:\s*[^;{}]*;/gu, ";");
  return new Set([...selectors.matchAll(/\.(-?[_a-zA-Z][\w-]*)/gu)].map((m) => m[1]));
}

export async function tailwindClasses(root = ROOT) {
  const require = createRequire(resolve(root, "../package.json"));
  const tailwind = (await import(pathToFileURL(require.resolve("tailwindcss")).href)).default;
  const entry = resolve(root, "index.css");
  const system = await tailwind.__unstable__loadDesignSystem(await readFile(entry, "utf8"), {
    base: dirname(entry),
    async loadStylesheet(id, base) {
      if (id !== "tailwindcss" && !id.startsWith("tailwindcss/"))
        return { path: join(base, id), base, content: "" };
      const path = require.resolve(id === "tailwindcss" ? "tailwindcss/index.css" : id);
      return { path, base: dirname(path), content: await readFile(path, "utf8") };
    },
  });
  return (tokens) => {
    const list = [...new Set(tokens)];
    const css = system.candidatesToCss(list);
    return new Set(list.filter((t, i) => css[i] !== null || TAILWIND_MARKER.test(t)));
  };
}

export function inspectClasses(file, code, styled, utilities) {
  const uses = classTokens(code);
  const known = utilities(uses.map((u) => u.token).filter((t) => !styled.has(t)));
  return uses
    .filter((u) => !styled.has(u.token) && !known.has(u.token) && !HOOK_CLASSES[u.token])
    .map((u) => ({
      file,
      line: u.line,
      message: `class ${u.token} matches no stylesheet rule and no Tailwind utility`,
    }));
}

export function inspectLayout(file, code) {
  const problems = [];
  const ast = parseSync(code, {
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
  });
  traverse(ast, {
    JSXOpeningElement(p) {
      const name = p.node.name.type === "JSXIdentifier" ? p.node.name.name : null;
      if (!BARE_LAYOUT.has(name)) return;
      if (p.node.attributes.some((a) => a.type !== "JSXAttribute" || a.name.name === "className"))
        return;
      problems.push({
        file,
        line: p.node.loc.start.line,
        message: `<${name}> without className: lay it out with Tailwind utilities or a stylesheet class`,
      });
    },
  });
  return problems;
}

async function sourceEntries(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  if (root !== ROOT) return entries;
  const addons = await readdir(ADDONS, { recursive: true, withFileTypes: true });
  return entries.concat(
    addons.filter((entry) => relative(ADDONS, entry.parentPath).split(sep).slice(1).includes("ui")),
  );
}

export function inspectAddonNames(file, code) {
  if (file.startsWith("../")) return [];
  return [...code.matchAll(ADDON_NAMES)].map((match) => ({
    file,
    line: code.slice(0, match.index).split("\n").length,
    message: `"${match[0]}" belongs to an add-on. Keep its name and code under addons/ and reach it through features/addons.`,
  }));
}

export async function errorTallyOf(root = ROOT) {
  const entries = await sourceEntries(root);
  const tally = { raw: [], silent: [] };
  for (const entry of entries) {
    if (!entry.isFile() || /\.(test|d)\.tsx?$/u.test(entry.name) || !/\.tsx?$/u.test(entry.name))
      continue;
    const path = join(entry.parentPath, entry.name);
    const file = relative(root, path).split(sep).join("/");
    const found = tallyErrors(file, await readFile(path, "utf8"));
    tally.raw.push(...found.raw);
    tally.silent.push(...found.silent);
  }
  return tally;
}

export const MAX_TSX_LINES = 400;
export const LEGACY_TSX_LINE_BUDGET = {
  "../../addons/youtube-player/ui/panel.tsx": 1059,
  "App.tsx": 948,
  "components/bot-avatar.tsx": 418,
  "components/bot-roster.tsx": 401,
  "components/bot-settings.tsx": 595,
  "components/browser-workspace.tsx": 590,
  "components/capture-panel.tsx": 575,
  "components/chat-blocks/agent-ui.tsx": 418,
  "components/cloud-build-approvals.tsx": 549,
  "components/cloud-releases.tsx": 641,
  "components/custom-provider-registry.tsx": 468,
  "components/deployment-dashboard.tsx": 849,
  "components/github-actions.tsx": 756,
  "components/insights-panel.tsx": 411,
  "components/journal-panel.tsx": 758,
  "components/model-settings.tsx": 547,
  "components/project-desk.tsx": 438,
  "components/project-navigator.tsx": 420,
  "components/project-workspace.tsx": 1421,
  "components/provider-panel.tsx": 800,
  "components/remote-app.tsx": 1183,
  "components/routines-panel.tsx": 565,
  "components/runner-profiles-section.tsx": 464,
  "components/session-banners.tsx": 412,
  "components/settings-panel.tsx": 407,
  "components/simulator-panel.tsx": 522,
  "components/suggestions-panel.tsx": 413,
  "components/swarm-board-panel.tsx": 631,
  "components/today-workspace.tsx": 1161,
  "components/vault-panel.tsx": 680,
  "components/virtual-messages.tsx": 580,
  "features/inbox/InboxPanel.tsx": 732,
  "features/onboarding/Onboarding.tsx": 721,
  "features/storage/WorkspaceMedia.tsx": 416,
  "features/usage/Panel.tsx": 480,
};

export function inspectFileSize(file, code) {
  if (!file.endsWith(".tsx")) return [];
  const lines = code.split("\n").length;
  const limit = LEGACY_TSX_LINE_BUDGET[file] ?? MAX_TSX_LINES;
  if (lines <= limit) return [];
  return [
    {
      file,
      line: limit + 1,
      message: `TSX file has ${lines} lines (limit ${limit}); split declarative sub-components or extract pure logic into a *-policy.ts module.`,
    },
  ];
}

export async function inspectDesktopUi(root = ROOT) {
  const entries = await sourceEntries(root);
  const problems = [];
  const styled = new Set();
  const cssFiles = new Map();
  const scoped = [];
  const totals = { alert: 0, locale: 0, clipboard: 0 };
  for (const entry of entries) {
    if (!entry.isFile() || /\.(test|d)\.tsx?$/u.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const file = relative(root, path).split(sep).join("/");
    const script = /\.tsx?$/u.test(entry.name);
    if (!script && !entry.name.endsWith(".css")) continue;
    const code = await readFile(path, "utf8");
    if (script) problems.push(...inspectSource(file, code, totals), ...inspectFileSize(file, code));
    else {
      if (!file.startsWith("../")) cssFiles.set(file, code);
      for (const name of stylesheetClasses(code)) styled.add(name);
    }
    if (classScope(file)) scoped.push([file, code]);
    problems.push(...inspectColors(file, code), ...inspectAddonNames(file, code));
  }
  const utilities = await tailwindClasses(root);
  for (const [file, code] of scoped)
    problems.push(...inspectClasses(file, code, styled, utilities), ...inspectLayout(file, code));
  problems.push(
    ...cssProblems(cssFiles),
    ...errorBudgetProblems(await errorTallyOf(root)),
    ...sharedUiBudgetProblems(totals),
  );
  return problems.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const problems = await inspectDesktopUi();
  for (const p of problems) console.error(`${ROOT}/${p.file}:${p.line} ${p.message}`);
  const tally = await errorTallyOf();
  console.log(
    `Error display: ${tally.raw.length}/${ERROR_BUDGET.raw} raw renderings, ${tally.silent.length}/${ERROR_BUDGET.silent} silent swallows.`,
  );
  console.log(`Desktop UI guards: ${problems.length} problem(s).`);
  if (problems.length) process.exitCode = 1;
}
