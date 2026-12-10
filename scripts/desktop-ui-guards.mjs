import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync, traverse } from "@babel/core";

const ROOT = "desktop-ui/src";
export const THEME_FILE = "theme.css";
const COLOR_FILES = {
  "features/organizations/policy.ts":
    "organization colors are user data saved as hex and edited with a color input",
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
  "components/youtube-panel.tsx",
  "components/simulator-panel.tsx",
]);
const RAW_FIELDS = {
  textarea: "Use Textarea from components/ui/input.",
  input:
    "Use the components/ui parts: Input, Checkbox, RadioGroup, Slider, DatePicker, FileButton.",
  select: "Use Select from components/ui/select.",
  button: "Use Button, MenuButton, Item or Pressable from components/ui.",
};

function owner(path) {
  const fn = path.getFunctionParent();
  if (!fn) return null;
  if (fn.node.id?.name) return fn.node.id.name;
  let p = fn.parentPath;
  if (p?.isCallExpression()) p = p.parentPath;
  return p?.isVariableDeclarator() && p.node.id.type === "Identifier" ? p.node.id.name : null;
}

export function inspectSource(file, code) {
  const problems = [];
  const ui = file.startsWith("components/ui/");
  const report = (node, message) => problems.push({ file, line: node.loc.start.line, message });
  const ast = parseSync(code, {
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
  });
  traverse(ast, {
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
      const callee = p.node.callee;
      const first = p.node.arguments[0];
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

export async function inspectDesktopUi(root = ROOT) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const problems = [];
  for (const entry of entries) {
    if (!entry.isFile() || /\.(test|d)\.tsx?$/u.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const file = relative(root, path).split(sep).join("/");
    const script = /\.tsx?$/u.test(entry.name);
    if (!script && !entry.name.endsWith(".css")) continue;
    const code = await readFile(path, "utf8");
    if (script) problems.push(...inspectSource(file, code));
    problems.push(...inspectColors(file, code));
  }
  return problems.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const problems = await inspectDesktopUi();
  for (const p of problems) console.error(`${ROOT}/${p.file}:${p.line} ${p.message}`);
  console.log(`Desktop UI guards: ${problems.length} problem(s).`);
  if (problems.length) process.exitCode = 1;
}
