import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync, traverse } from "@babel/core";
import { argumentContracts } from "./tauri-arguments.mjs";

function values(expr, visiting = new Set()) {
  if (!expr?.node || visiting.has(expr.node)) return [];
  const seen = new Set(visiting).add(expr.node);
  if (expr.isStringLiteral()) return [expr.node.value];
  if (expr.isConditionalExpression()) {
    const yes = values(expr.get("consequent"), seen);
    const no = values(expr.get("alternate"), seen);
    return yes.length && no.length ? [...yes, ...no] : [];
  }
  if (!expr.isIdentifier()) return [];
  const binding = expr.scope.getBinding(expr.node.name);
  if (binding?.path.isVariableDeclarator() && binding.constant)
    return values(binding.path.get("init"), seen);
  if (binding?.kind !== "param") return [];
  const fn = binding.path.getFunctionParent();
  const index = fn.node.params.indexOf(binding.path.node);
  const owner = fn.isFunctionDeclaration() ? fn : fn.parentPath;
  const id = owner.node.id?.name;
  const caller = id && owner.scope.getBinding(id);
  if (!caller || index < 0 || !caller.referencePaths.length) return [];
  const found = [];
  for (const ref of caller.referencePaths) {
    if (!ref.parentPath.isCallExpression() || ref.key !== "callee") return [];
    const names = values(ref.parentPath.get("arguments")[index], seen);
    if (!names.length) return [];
    found.push(...names);
  }
  return found;
}

export function registeredCommands(main) {
  const registered = new Set();
  for (const match of main.matchAll(/tauri::generate_handler!\[([^\]]+)\]/gs)) {
    for (const entry of match[1].split(",")) {
      const id = entry.trim().split("::").pop();
      if (id) registered.add(id);
    }
  }
  if (!registered.size) throw Error("No Tauri command registration found");
  return registered;
}

export async function inspectCommandRoutes() {
  const main = await readFile("src-tauri/src/main.rs", "utf8");
  const registered = registeredCommands(main);
  const adapters = new Map();
  const calls = new Map();
  const unresolved = [];
  const payloads = [];
  const contracts = await argumentContracts();
  for (const root of ["desktop-ui/src", "addons"]) {
    const files = (await readdir(root, { recursive: true })).filter(
      (file) =>
        /\.tsx?$/.test(file) &&
        !/\.(test|d)\.tsx?$/.test(file) &&
        (root !== "addons" || /^[^/]+\/ui\//.test(file)),
    );
    for (const file of files.sort()) {
      const path = join(root, file);
      const code = await readFile(path, "utf8");
      const ast = parseSync(code, {
        configFile: false,
        babelrc: false,
        parserOpts: { plugins: ["typescript", "jsx"] },
      });
      traverse(ast, {
        SwitchStatement(p) {
          if (
            path !== "desktop-ui/src/lib/host-commands.ts" ||
            p.node.discriminant.name !== "command"
          )
            return;
          for (const row of p.node.cases) {
            if (row.test?.type === "StringLiteral") adapters.set(row.test.value, path);
          }
        },
        CallExpression(p) {
          const callee = p.get("callee");
          if (!callee.isIdentifier()) return;
          const binding = p.scope.getBinding(callee.node.name);
          if (!binding?.path.isImportSpecifier()) return;
          const name = binding.path.node.imported.name;
          const source = binding.path.parent.source.value;
          const native = name === "invoke" && source === "@tauri-apps/api/core";
          const adapted =
            /(?:^|\/)(?:workspace|host-commands)(?:\.ts)?$/.test(source) &&
            ["call", "poll", "hostCommand"].includes(name);
          if (!native && !adapted) return;
          const expression = p.get("arguments")[0];
          const fn = p.getFunctionParent()?.node.id?.name;
          if (
            expression?.isIdentifier({ name: "command" }) &&
            ((file === "lib/workspace.ts" && fn === "call" && name === "hostCommand") ||
              (file === "lib/host-commands.ts" && fn === "hostCommand" && native))
          )
            return;
          const names = values(expression);
          const site = `${path}:${p.node.loc.start.line}`;
          if (!names.length) unresolved.push(site);
          for (const id of new Set(names)) {
            const arg = p.node.arguments[1];
            if (
              !arg ||
              (arg.type === "ObjectExpression" &&
                arg.properties.every((prop) => prop.type === "ObjectProperty" && !prop.computed))
            ) {
              payloads.push({
                id,
                native,
                site,
                keys: arg?.properties.map((prop) => prop.key.name ?? prop.key.value) ?? [],
              });
            }
            const key = (native ? "invoke " : "host ") + id;
            const row = calls.get(key) ?? { name: id, native, sites: [] };
            row.sites.push(site);
            calls.set(key, row);
          }
        },
      });
    }
  }
  const routes = [...calls.values()]
    .map((row) => ({
      ...row,
      target:
        (!row.native && adapters.get(row.name)) || (registered.has(row.name) ? "Tauri" : null),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || Number(a.native) - Number(b.native));
  const incomplete = payloads
    .filter((p) => p.native || !adapters.has(p.id))
    .flatMap((p) => {
      const missing = (contracts.get(p.id) ?? []).filter((k) => !p.keys.includes(k));
      return missing.length ? [{ command: p.id, missing, site: p.site }] : [];
    });
  return { routes, unresolved, incomplete };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { routes, unresolved, incomplete } = await inspectCommandRoutes();
  const missing = routes.filter((row) => !row.target);
  for (const row of process.argv.includes("--all") ? routes : missing)
    console.log(
      [row.name, row.native ? "invoke" : "call/poll", row.target ?? "MISSING", ...row.sites].join(
        "\t",
      ),
    );
  for (const site of unresolved) console.error("Unresolved dynamic command:", site);
  console.error(
    new Set(missing.map((row) => row.name)).size,
    "unregistered names,",
    unresolved.length,
    "unresolved call sites",
  );
  for (const row of incomplete)
    console.error("Missing native arguments:", row.command, row.missing.join(", "), row.site);
  if (missing.length || unresolved.length || incomplete.length) process.exitCode = 1;
}
