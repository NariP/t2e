import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync, traverse } from "@babel/core";

const ROOT = "desktop-ui/src";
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

export async function inspectDesktopUi(root = ROOT) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const problems = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.tsx?$/u.test(entry.name) || /\.(test|d)\.tsx?$/u.test(entry.name))
      continue;
    const path = join(entry.parentPath, entry.name);
    const file = relative(root, path).split(sep).join("/");
    problems.push(...inspectSource(file, await readFile(path, "utf8")));
  }
  return problems.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

export const MOVED_PARTS_BUDGET = 30;

export function guardVerdict(problems) {
  const moved = problems.filter((p) => p.file.startsWith("features/"));
  const original = problems.filter((p) => !p.file.startsWith("features/"));
  const failing = moved.length > MOVED_PARTS_BUDGET ? [...original, ...moved] : original;
  return { failing, known: moved.length > MOVED_PARTS_BUDGET ? 0 : moved.length };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { failing, known } = guardVerdict(await inspectDesktopUi());
  for (const p of failing) console.error(`${ROOT}/${p.file}:${p.line} ${p.message}`);
  console.log(
    `Desktop UI guards: ${failing.length} problem(s), ${known} known in moved t2e parts (limit ${MOVED_PARTS_BUDGET}).`,
  );
  if (failing.length) process.exitCode = 1;
}
