const LITERAL = /r(#*)"([\s\S]*?)"\1|"((?:[^"\\]|\\[\s\S])*)"/gu;
const SQL_START =
  /^(?:select\b|with\s+(?:recursive\s+)?\w+\s*(?:\([^)]*\)\s*)?as\b|update\s+\S+(?:\s+as\s+\w+)?\s+set\b|delete\s+from\b|(?:insert\s+(?:or\s+\w+\s+)?|replace\s+)into\b)/iu;

export function isQuery(text) {
  return SQL_START.test(text) && /\b(?:from|into|set)\b|[(*]/iu.test(text);
}

function literalText(match) {
  return (
    match[2] ??
    match[3]
      .replace(/\\\n\s*/gu, "")
      .replace(/\\(n|r|t|"|\\)/gu, (_, ch) => ({ n: "\n", r: "\r", t: "\t" })[ch] ?? ch)
  );
}

function stringPart(part) {
  const match = [...part.matchAll(LITERAL)][0];
  return match?.[0] === part ? literalText(match) : undefined;
}

export function argumentsAt(text, start) {
  const args = [];
  let begin = start;
  let depth = 0;
  for (const token of text
    .slice(start)
    .matchAll(new RegExp(`${LITERAL.source}|[(),{}\\[\\]]`, "gu"))) {
    const index = start + token.index;
    if ("({[".includes(token[0])) depth++;
    if (")}]".includes(token[0])) {
      if (depth === 0) {
        args.push(text.slice(begin, index).trim());
        return { args: args.filter(Boolean), end: index + 1 };
      }
      depth--;
    }
    if (depth === 0 && token[0] === ",") {
      args.push(text.slice(begin, index).trim());
      begin = index + 1;
    }
  }
  return { args: [], end: start };
}

function options(format, get) {
  let position = 0;
  let results = [""];
  for (const part of format.matchAll(/\{\{|\}\}|\{([\w]*)\}|[^{}]+|[{}]/gu)) {
    if (part[1] !== undefined) {
      const choices = get(part[1] || String(position++));
      if (!choices.length) return [];
      results = results.flatMap((head) => choices.map((value) => head + value));
    } else {
      const value = part[0] === "{{" || part[0] === "}}" ? part[0][0] : part[0];
      results = results.map((head) => head + value);
    }
  }
  return results;
}

function conditionalAt(text, position) {
  const condition = text.slice(position).match(/^if\s+[^{};]+\{\s*/u);
  if (!condition) return undefined;
  const yes = argumentsAt(text, position + condition[0].length);
  if (yes.args.length !== 1) return undefined;
  const otherwise = text.slice(yes.end).match(/^\s*else\s+/u);
  if (!otherwise) return undefined;
  const next = yes.end + otherwise[0].length;
  const no = text[next] === "{" ? argumentsAt(text, next + 1) : conditionalAt(text, next);
  if (!no?.args.length) return undefined;
  return { args: [...yes.args, ...no.args], end: no.end };
}

export function expandSqlTemplates(files, source) {
  const entries = new Map();
  const fragments = new Set();
  const declarations = new Map();
  const sources = new Map(files.map((file) => [file.name, source(file)]));
  for (const [file, text] of sources) {
    for (const declaration of text.matchAll(
      /\b(?:let\s+(?:mut\s+)?|const\s+)([\w]+)\s*(?::\s*(?:&str|[iu](?:size|\d+))\s*)?=\s*(?:\|\|\s*)?/gu,
    )) {
      const position = declaration.index + declaration[0].length;
      const literal = [...text.slice(position).matchAll(LITERAL)][0];
      const rest = text.slice(position);
      const expression = rest.match(/^(concat!|format!)\s*\(/u);
      const atom = rest.match(/^(\w+!\(\)|[\d_]+)\s*;/u)?.[1];
      const choices = conditionalAt(text, position);
      if (literal?.index === 0 || expression || atom || choices) {
        const start = expression ? position + expression[0].length : position;
        const direct = atom ?? literal?.[0];
        const info =
          choices ??
          (expression
            ? argumentsAt(text, start)
            : { args: [direct], end: position + direct.length });
        const statement = {
          file,
          start,
          name: declaration[1],
          kind: choices ? "choices" : expression?.[1],
          args: info.args,
        };
        const definitions = declarations.get(statement.name) ?? [];
        definitions.push(statement);
        declarations.set(statement.name, definitions);
      }
    }
    for (const definition of text.matchAll(
      /\bmacro_rules!\s+(\w+)\s*\{\s*\(\s*\)\s*=>\s*\{\s*/gu,
    )) {
      const start = definition.index + definition[0].length;
      const literal = [...text.slice(start).matchAll(LITERAL)][0];
      if (text.startsWith("concat!(", start)) {
        const { args, end } = argumentsAt(text, start + "concat!(".length);
        declarations.set(`${definition[1]}!()`, [{ file, start, end, kind: "concat!", args }]);
        continue;
      }
      if (literal?.index !== 0) continue;
      declarations.set(`${definition[1]}!()`, [
        { file, start, end: start + literal[0].length, args: [literal[0]] },
      ]);
    }
  }
  const relevant = (name, file, start) => {
    const named = declarations.get(name) ?? [];
    const sameFile = named.filter((item) => item.file === file);
    if (sameFile.length > 1) {
      return [sameFile.filter((item) => item.start < start).at(-1) ?? sameFile[0]];
    }
    if (sameFile.length) return sameFile;
    return named.length === 1 ? named : [];
  };
  const resolve = (part, file, start, seen) => {
    const value = stringPart(part);
    if (value !== undefined) return [value];
    if (/^[\d_]+$/u.test(part)) return [part.replaceAll("_", "")];
    const name = part
      .split("::")
      .at(-1)
      .replace(/\(\)$/u, (suffix) => (part.includes("!") ? suffix : ""));
    const call = part.match(/^(\w+)\(\s*("(?:[^"\\]|\\[\s\S])*")\s*\)$/u);
    if (call) {
      const text = sources.get(file) ?? "";
      const helper = text.match(
        new RegExp(
          `\\bfn\\s+${call[1]}\\(\\s*(\\w+)\\s*:\\s*&str\\s*\\)[^{]*\\{\\s*format!\\s*\\(`,
          "u",
        ),
      );
      if (helper) {
        const { args } = argumentsAt(text, helper.index + helper[0].length);
        const format = stringPart(args[0]);
        if (format !== undefined) {
          return options(format, (slot) => (slot === helper[1] ? [stringPart(call[2])] : []));
        }
      }
    }
    const values = relevant(name, file, start)
      .filter((definition) => !seen.has(definition))
      .flatMap((definition) => render(definition, new Set([...seen, definition])));
    for (const value of values) fragments.add(value.trim());
    return values;
  };
  const render = ({ args, kind, file, start }, seen) => {
    if (!args.length) return [];
    const get = (part) => resolve(part, file, start, seen);
    if (kind === "choices") {
      const variants = args.map(get);
      return variants.every((choices) => choices.length) ? variants.flat() : [];
    }
    if (kind === "concat!") {
      return args.reduce(
        (all, part) => all.flatMap((head) => get(part).map((value) => head + value)),
        [""],
      );
    }
    const [format, ...values] = args;
    if (kind !== "format!") return get(format);
    const bindings = new Map();
    let position = 0;
    for (const value of values) {
      const named = value.match(/^(\w+)\s*=\s*([\s\S]+)$/u);
      bindings.set(named ? named[1] : String(position++), named ? named[2] : value);
    }
    return options(stringPart(format) ?? "", (name) => get(bindings.get(name) ?? name));
  };
  for (const [file, text] of sources) {
    const found = [];
    for (const call of text.matchAll(/\b(concat!|format!)\s*\(/gu)) {
      const contents = call.index + call[0].length;
      const match = [...text.slice(contents).trimStart().matchAll(LITERAL)][0];
      if (match?.index !== 0) continue;
      const pattern = literalText(match).trim();
      const remainder = pattern.replace(/^(?:\{\w*\}\s*)+/u, "");
      const canStart =
        isQuery(pattern) || isQuery(remainder) || /^SELECT\s+.*\{\w+\}/su.test(pattern);
      const startsWithFragment = pattern.match(/^\{([\w]+)\}/u)?.[1];
      if (
        !canStart &&
        (!startsWithFragment ||
          !resolve(startsWithFragment, file, contents, new Set()).some((fragment) =>
            isQuery(fragment.trim()),
          ))
      )
        continue;
      const { args, end } = argumentsAt(text, contents);
      const queries = render({ args, kind: call[1], file, start: call.index }, new Set())
        .map((sql) => ({ sql: sql.trim(), via: call[1] }))
        .filter(({ sql }) => isQuery(sql));
      found.push({
        start: call.index,
        end,
        pattern,
        queries: [...new Map(queries.map((value) => [value.sql, value])).values()],
      });
    }
    if (found.length) entries.set(file, found);
  }
  return { entries, fragments };
}
