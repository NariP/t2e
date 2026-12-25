export const RUST_TEST_FILE = /(?:_tests?\.rs|\/tests\.rs|\/tests\/[^/]+\.rs|\/test_support\.rs)$/u;
const CHARACTER = /^b?'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]{1,6}\}|[^xu])|[^\\'\n])'/u;
const RAW_STRING = /^b?r(#*)"/u;
const WORD = /[A-Za-z0-9_]/u;
const TEST_ATTRIBUTE =
  /#\[\s*(?:cfg\(\s*test\s*\)|cfg\(\s*all\(\s*test\b[^\]]*\)|(?:\w+::)*test(?:\([^\]]*\))?)\s*\]/gu;
const WHOLE_FILE = /^\s*#!\[\s*cfg\(\s*test\s*\)\s*\]/u;
const ATTRIBUTE = /\s*#\[/y;
const ITEM =
  /\s*(?:pub(?:\s*\([^)]*\))?\s+)?(?:(?:default|async|unsafe|const|extern)\s+)*(?:fn|mod|use|impl|struct|enum|union|trait|type|const|static|macro_rules\s*!|thread_local\s*!)(?![A-Za-z0-9_])/y;

const blank = (text) => text.replace(/[^\n]/gu, " ");

function stringEnd(code, from) {
  let i = from;
  while (i < code.length && code[i] !== '"') i += code[i] === "\\" ? 2 : 1;
  return Math.min(i + 1, code.length);
}

function commentEnd(code, from) {
  let depth = 0;
  let i = from;
  while (i < code.length) {
    if (code.startsWith("/*", i)) {
      depth++;
      i += 2;
    } else if (code.startsWith("*/", i)) {
      depth--;
      i += 2;
      if (!depth) return i;
    } else i++;
  }
  return code.length;
}

function literalEnd(code, i) {
  const c = code[i];
  if (c === '"') return stringEnd(code, i + 1);
  const starts = !WORD.test(code[i - 1] ?? "");
  if ((c === "r" || c === "b") && starts) {
    const raw = RAW_STRING.exec(code.slice(i, i + 80));
    if (raw) {
      const close = `"${raw[1]}`;
      const end = code.indexOf(close, i + raw[0].length);
      return end < 0 ? code.length : end + close.length;
    }
    if (c === "b" && code[i + 1] === '"') return stringEnd(code, i + 2);
  }
  if (c === "'" || (c === "b" && code[i + 1] === "'" && starts)) {
    const character = CHARACTER.exec(code.slice(i, i + 16));
    if (character) return i + character[0].length;
  }
  return -1;
}

export function outline(code) {
  const text = [];
  const shape = [];
  let plain = 0;
  let i = 0;
  const take = (end, kept) => {
    const before = code.slice(plain, i);
    const taken = code.slice(i, end);
    text.push(before, kept ? taken : blank(taken));
    shape.push(before, blank(taken));
    i = end;
    plain = end;
  };
  while (i < code.length) {
    const c = code[i];
    if (c === "/" && code[i + 1] === "/") {
      const end = code.indexOf("\n", i);
      take(end < 0 ? code.length : end, false);
    } else if (c === "/" && code[i + 1] === "*") take(commentEnd(code, i), false);
    else {
      const end = c === '"' || c === "'" || c === "r" || c === "b" ? literalEnd(code, i) : -1;
      if (end < 0) i++;
      else take(end, true);
    }
  }
  const rest = code.slice(plain);
  return { text: text.join("") + rest, shape: shape.join("") + rest };
}

function closing(shape, from) {
  let depth = 0;
  for (let i = from; i < shape.length; i++) {
    const c = shape[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth <= 0) return i + 1;
    }
  }
  return shape.length;
}

function itemEnd(shape, from) {
  ITEM.lastIndex = from;
  const item = ITEM.test(shape);
  let depth = 0;
  for (let i = from; i < shape.length; i++) {
    const c = shape[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth < 0) return i;
      if (depth === 0 && c === "}") return i + 1;
    } else if (depth === 0 && (c === ";" || (c === "," && !item))) return i + 1;
  }
  return shape.length;
}

export function blockEnd(shape, open) {
  return closing(shape, open);
}

function testRanges(shape) {
  const ranges = [];
  for (const found of shape.matchAll(TEST_ATTRIBUTE)) {
    if (ranges.length && found.index < ranges.at(-1)[1]) continue;
    let at = found.index + found[0].length;
    for (;;) {
      ATTRIBUTE.lastIndex = at;
      if (!ATTRIBUTE.test(shape)) break;
      at = closing(shape, ATTRIBUTE.lastIndex - 1);
    }
    ranges.push([found.index, itemEnd(shape, at)]);
  }
  return ranges;
}

function parts(file, code) {
  const { text, shape } = outline(code);
  const whole = RUST_TEST_FILE.test(file) || WHOLE_FILE.test(shape);
  return { text, shape, ranges: whole ? [[0, code.length]] : testRanges(shape) };
}

export function split(file, code) {
  const { text, shape, ranges } = parts(file, code);
  const product = [];
  const tests = [];
  const structure = [];
  let at = 0;
  for (const [start, end] of ranges) {
    product.push(text.slice(at, start), blank(text.slice(start, end)));
    structure.push(shape.slice(at, start), blank(shape.slice(start, end)));
    tests.push(blank(text.slice(at, start)), text.slice(start, end));
    at = end;
  }
  product.push(text.slice(at));
  structure.push(shape.slice(at));
  if (ranges.length === 1 && ranges[0][0] === 0 && ranges[0][1] === code.length)
    return { product: "", tests: text, shape: "" };
  return { product: product.join(""), tests: tests.join(""), shape: structure.join("") };
}

export function inTests(file, code, lines) {
  const { ranges } = parts(file, code);
  const starts = [0];
  for (let i = code.indexOf("\n"); i >= 0; i = code.indexOf("\n", i + 1)) starts.push(i + 1);
  return lines.some((line) => {
    const start = starts[line - 1];
    if (start === undefined) return false;
    const end = starts[line] ?? code.length + 1;
    return ranges.some(([from, to]) => start < to && end > from);
  });
}
