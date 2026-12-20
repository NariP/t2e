import { argumentsAt } from "./schema-guard-templates.mjs";

function parameterCount(db, sql) {
  const stmt = db.prepare(`EXPLAIN ${sql}`);
  const named = new Set();
  for (const token of sql.matchAll(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\/|[:@$][a-zA-Z_]\w*/gu,
  )) {
    if (/^[:@$]/u.test(token[0])) named.add(token[0]);
  }
  const names = named.size ? [Object.fromEntries([...named].map((name) => [name, null]))] : [];
  const accepts = (count) => {
    try {
      stmt.all(...names, ...Array(count).fill(null));
      return true;
    } catch (error) {
      if (error.errcode !== 25) throw error;
      return false;
    }
  };
  let low = 0;
  let high = 1;
  while (accepts(high)) high *= 2;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (accepts(mid)) low = mid;
    else high = mid;
  }
  return low + named.size;
}

function arity(bindings) {
  const prefix = bindings?.match(/^(?:params!\s*)?\[\s*/u);
  if (!prefix) return undefined;
  const { args } = argumentsAt(bindings, prefix[0].length);
  if (args.some((arg) => arg.includes(";"))) return undefined;
  return args.length;
}

function invocation(text, call) {
  const start = call.index + call[0].length;
  const { args, end } = argumentsAt(text, start);
  const line = text.slice(0, call.index).split("\n").length;
  return { args, end, line, start };
}

function sqlExpression(text, invocation) {
  const arg = invocation.args[0];
  const direct = text.indexOf(arg, invocation.start);
  const name = arg.match(/^&?([a-zA-Z_]\w*)$/u)?.[1];
  if (!name) return [direct, direct + arg.length];
  const prefix = text.slice(0, invocation.start);
  const declarations = [
    ...prefix.matchAll(
      new RegExp(`\\b(?:let|const)\\s+(?:mut\\s+)?${name}\\s*(?::\\s*&str\\s*)?=\\s*`, "gu"),
    ),
  ];
  const declaration = declarations.at(-1);
  if (!declaration) return [direct, direct + arg.length];
  const start = declaration.index + declaration[0].length;
  let depth = 0;
  for (const token of text
    .slice(start, invocation.start)
    .matchAll(/r#"[\s\S]*?"#|"(?:[^"\\]|\\[\s\S])*"|[({\[)}\];]/gu)) {
    if ("({[".includes(token[0])) depth++;
    if (")}]".includes(token[0])) depth--;
    if (token[0] === ";" && depth === 0) return [start, start + token.index];
  }
  return [direct, direct + arg.length];
}

function check(db, results, file, entry, call, slot) {
  const columns = entry.columns;
  const bound = arity(call.args[slot]);
  const where = `${file}:${call.line}`;
  if (bound !== undefined) {
    const required = parameterCount(db, entry.sql);
    if (required !== bound)
      results.add(`${where} expected ${required} SQL parameters, found ${bound} arguments`);
  }
  const closure = call.args.slice(slot + 1).join(",");
  const row = closure.match(/^\s*\|(\w+)\|/u)?.[1];
  if (!row) return;
  const field = new RegExp(
    `\\b${row}\\s*\\.\\s*get(?:_unwrapped)?\\s*(?:::\\s*<[^()]+?>+)?\\s*\\(\\s*(\\d+|"[^"\\n]+")\\s*\\)`,
    "gu",
  );
  for (const [, key] of closure.matchAll(field)) {
    if (key.startsWith('"')) {
      const name = key.slice(1, -1);
      if (!columns.some((column) => column.name.toLowerCase() === name.toLowerCase())) {
        results.add(`${where} column ${name} is absent from the result`);
      }
    } else if (Number(key) >= columns.length) {
      results.add(`${where} column index ${key} exceeds the ${columns.length} selected columns`);
    }
  }
}

export function inspectBindings(db, file, text, prepared) {
  const mismatches = new Set();
  const calls = [
    ...text.matchAll(
      /\b(\w+)?\s*\.\s*(query_row|query_map|query|execute|prepare|prepare_cached)\s*\(/gu,
    ),
  ];
  for (const call of calls) {
    const use = invocation(text, call);
    if (!use.args.length) continue;
    const [start, end] = sqlExpression(text, use);
    const variants = prepared.filter((entry) => start <= entry.index && entry.index < end);
    if (/^prepare/u.test(call[2])) {
      if (!variants.length) continue;
      const assignment = text
        .slice(Math.max(0, call.index - 150), call.index)
        .match(/\blet\s+(?:mut\s+)?(\w+)\s*=[^;{}]*$/u);
      if (!assignment) continue;
      const name = assignment[1];
      const tail = text.slice(use.end);
      const reassignment = tail.search(new RegExp(`\\blet\\s+(?:mut\\s+)?${name}\\s*=`, "u"));
      const later = reassignment === -1 ? text.length : use.end + reassignment;
      for (const reader of calls.filter(
        (item) =>
          item.index > use.end &&
          item.index < later &&
          item[1] === name &&
          !/^prepare/u.test(item[2]),
      )) {
        for (const entry of variants)
          check(db, mismatches, file, entry, invocation(text, reader), 0);
      }
    } else {
      for (const entry of variants) check(db, mismatches, file, entry, use, 1);
    }
  }
  return [...mismatches];
}
