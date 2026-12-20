import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const SNAPSHOT = "src-tauri/schema.sql";
const ALLOWED = "scripts/schema-guard-unprepared.json";
const SOURCES = "src-tauri/src";
const TEST_FILE = /(?:_tests?\.rs|\/tests\.rs|\/tests\/|test_support)/u;
const TEST_MODULE = /#\[cfg\(test\)\]\s*mod \w+\s*\{/u;
const FLAG_NAME =
  /^(?:archived|enabled|paused|is_\w+|done|handled|delivered|acknowledged|writable|unread|important|internal|connected|interrupted|closed|approved)$/u;
const STATE_NAME = /^(?:state|status|phase)$/u;
const THREAD_NAME = /^(?:thread|thread_id|lead_thread|owner_thread)$/u;
const OLD_TIME_NAME = /^(?:created|updated|stamp)$/u;
const RUST_STRING = /r#"([\s\S]*?)"#|"((?:[^"\\]|\\[\s\S])*)"/gu;
const QUERY_START = /^(?:select|with|update|delete)\b/iu;
const STATEMENT_START =
  /^(?:select|with\s+(?:recursive\s+)?\w+\s*(?:\([^)]*\)\s*)?as|update\s+\S+(?:\s+as\s+\w+)?\s+set|delete\s+from|insert\s+(?:or\s+\w+\s+)?into)\b/iu;
const SCHEMA_HOME = /^workspace\/(?:migrations|legacy_baseline)\//u;
const SCHEMA_CHANGE =
  /\b(DROP\s+(?:TABLE|INDEX|TRIGGER|VIEW)|CREATE\s+(?:TEMP(?:ORARY)?\s+)?VIEW|CREATE\s+(?:VIRTUAL\s+)?TABLE|ALTER\s+TABLE|CREATE\s+TRIGGER|CREATE\s+(?:UNIQUE\s+)?INDEX)\b/giu;
const MIGRATIONS = "workspace/migrations/mod.rs";
export const LARGE_TABLES = [
  "messages",
  "run_jobs",
  "run_activities",
  "usage_events",
  "usage_details",
  "memories",
  "notices",
  "deliveries",
  "threads",
];
export const BUDGET = {
  notStrict: 169,
  jsonWithoutCheck: 9,
  flagWithoutCheck: 21,
  timeNames: 15,
  threadRefWithoutFk: 13,
  threadExtensions: 14,
  messageExtensions: 8,
  unusedTables: 0,
  deferredTransactions: 0,
  largeTableScans: 5,
  ddlOutsideMigrations: 0,
  migrationGaps: 0,
  triggers: 30,
  messageTriggers: 0,
  stateWriters: 0,
};

function open(schema) {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  return db;
}

function escaped(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function hasCheck(sql, column, rule) {
  return new RegExp(`CHECK\\s*\\(\\s*${rule.replace("COLUMN", escaped(column))}`, "iu").test(sql);
}

function foreignKeys(db, table) {
  const keys = new Map();
  for (const row of db.prepare(`PRAGMA foreign_key_list("${table}")`).all()) {
    if (!keys.has(row.id)) keys.set(row.id, { parent: row.table, columns: [] });
    keys.get(row.id).columns.push(row.from);
  }
  return [...keys.values()];
}

function indexedColumns(db, table, primaryKey) {
  const indexes = db
    .prepare(`PRAGMA index_list("${table}")`)
    .all()
    .map((index) =>
      db
        .prepare(`PRAGMA index_info("${index.name}")`)
        .all()
        .map((column) => column.name),
    );
  if (primaryKey.length) indexes.push(primaryKey);
  return indexes;
}

export function inspectSchema(schema) {
  const db = open(schema);
  const found = {
    fkWithoutIndex: [],
    notStrict: [],
    jsonWithoutCheck: [],
    flagWithoutCheck: [],
    stateWithoutCheck: [],
    timeNames: [],
    threadRefWithoutFk: [],
    threadExtensions: [],
    messageExtensions: [],
    messageTriggers: [],
    triggers: [],
    tables: [],
  };
  const tables = db
    .prepare(
      "SELECT name,sql FROM sqlite_schema WHERE type='table' AND sql NOT LIKE 'CREATE VIRTUAL%' AND name NOT LIKE 'sqlite_%' AND name NOT GLOB '*_fts_*' ORDER BY rowid",
    )
    .all();
  for (const { name, sql } of tables) {
    found.tables.push(name);
    const columns = db.prepare(`PRAGMA table_info("${name}")`).all();
    const primaryKey = columns
      .filter((column) => column.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map((column) => column.name);
    const indexes = indexedColumns(db, name, primaryKey);
    const keys = foreignKeys(db, name);
    const keyColumns = new Set(keys.flatMap((key) => key.columns));
    for (const key of keys) {
      const covered = indexes.some((index) =>
        key.columns.every((column, at) => index[at] === column),
      );
      if (!covered) found.fkWithoutIndex.push(`${name}(${key.columns.join(",")})`);
    }
    if (!/\)\s*STRICT\s*(?:,\s*WITHOUT\s+ROWID\s*)?$/iu.test(sql)) found.notStrict.push(name);
    for (const column of columns) {
      const label = `${name}.${column.name}`;
      const holdsJson =
        /_json$/u.test(column.name) || /^'(?:\[\]|\{\})'$/u.test(column.dflt_value ?? "");
      if (holdsJson && !hasCheck(sql, column.name, "json_valid\\s*\\(\\s*COLUMN\\s*\\)")) {
        found.jsonWithoutCheck.push(label);
      }
      const isFlag = /^INT/iu.test(column.type) && FLAG_NAME.test(column.name);
      if (isFlag && !hasCheck(sql, column.name, "COLUMN\\s+IN\\s*\\(\\s*0\\s*,\\s*1\\s*\\)")) {
        found.flagWithoutCheck.push(label);
      }
      if (STATE_NAME.test(column.name) && !hasCheck(sql, column.name, "COLUMN\\s+IN\\b")) {
        found.stateWithoutCheck.push(label);
      }
      const isTextTime = /_at$/u.test(column.name) && !/^INT/iu.test(column.type);
      if (OLD_TIME_NAME.test(column.name) || isTextTime) found.timeNames.push(label);
      if (THREAD_NAME.test(column.name) && !keyColumns.has(column.name)) {
        found.threadRefWithoutFk.push(label);
      }
    }
    const parent = keys.find((key) => key.columns.length === 1 && key.columns[0] === primaryKey[0]);
    if (primaryKey.length === 1 && parent?.parent === "threads") found.threadExtensions.push(name);
    if (primaryKey.length === 1 && parent?.parent === "messages")
      found.messageExtensions.push(name);
  }
  for (const trigger of db
    .prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY rowid")
    .all()) {
    found.triggers.push(trigger.name);
    if (/INSERT\s+(?:OR\s+\w+\s+)?INTO\s+messages\b/iu.test(trigger.sql))
      found.messageTriggers.push(trigger.name);
  }
  db.close();
  return found;
}

function productCode(file) {
  if (TEST_FILE.test(file.name)) return "";
  const end = file.text.search(TEST_MODULE);
  return end < 0 ? file.text : file.text.slice(0, end);
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

export function inspectSources(files, tables) {
  const found = { unusedTables: [], deferredTransactions: [] };
  const sources = files.map((file) => ({ name: file.name, text: productCode(file) }));
  for (const table of tables) {
    const name = escaped(table);
    const used = new RegExp(
      `(?:FROM|JOIN|INTO|UPDATE)\\s+${name}\\b|\\b${name}\\s*(?:AS\\s+\\w+\\s+)?SET\\b`,
      "iu",
    );
    if (!sources.some((source) => used.test(source.text))) found.unusedTables.push(table);
  }
  for (const source of sources) {
    for (const match of source.text.matchAll(/\.(?:unchecked_)?transaction\(\)/gu)) {
      found.deferredTransactions.push(`${source.name}:${lineOf(source.text, match.index)}`);
    }
  }
  return found;
}

function unescaped(text) {
  return text
    .replace(/\\\n\s*/gu, "")
    .replace(/\\n/gu, "\n")
    .replace(/\\"/gu, '"');
}

export function inspectMigrations(files) {
  const found = { ddlOutsideMigrations: [], migrationGaps: [] };
  for (const file of files) {
    if (SCHEMA_HOME.test(file.name)) continue;
    const text = productCode(file);
    for (const match of text.matchAll(SCHEMA_CHANGE))
      found.ddlOutsideMigrations.push(`${file.name}:${lineOf(text, match.index)} ${match[1]}`);
  }
  const list = files.find((file) => file.name === MIGRATIONS);
  const versions = [...(list?.text ?? "").matchAll(/\bversion:\s*(\d+)/gu)].map(([, n]) =>
    Number(n),
  );
  if (!versions.length) found.migrationGaps.push("no migrations");
  versions.forEach((version, at) => {
    if (version !== at + 1) found.migrationGaps.push(`${at + 1} is ${version}`);
  });
  return found;
}

const LEADING_SPACE = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/u;

export function splitStatements(sql) {
  const parts = [];
  let start = 0;
  const add = (end) => {
    const part = sql.slice(start, end);
    const at = start + (part.match(LEADING_SPACE)?.[0].length ?? 0);
    parts.push({ at, end });
    start = end + 1;
  };
  for (const match of sql.matchAll(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\/|;/gu))
    if (match[0] === ";") add(match.index);
  add(sql.length);
  return parts;
}

function statements(file) {
  const text = productCode(file);
  return [...text.matchAll(RUST_STRING)].flatMap((match) => {
    const isRaw = match[1] !== undefined;
    const source = isRaw ? match[1] : match[2];
    const sameLength = isRaw ? source : source.replace(/\\n/gu, " \n").replace(/\\"/gu, '""');
    const first = match.index + match[0].indexOf(source);
    return splitStatements(sameLength).map(({ at, end }) => {
      const sql = source.slice(at, end);
      const index = first + at;
      return { sql: (isRaw ? sql : unescaped(sql)).trim(), line: lineOf(text, index), index };
    });
  });
}

const STATE_OWNERS = {
  tasks: { column: "state", file: "workspace/delegation.rs", writers: ["set_state"] },
  threads: { column: "archived", file: "workspace/delegation.rs", writers: ["set_archived"] },
  thread_decisions: {
    column: "state",
    file: "workspace/decisions.rs",
    writers: ["open", "settle"],
  },
  bot_auto: { column: "state", file: "today/bot_autonomy.rs", writers: ["set_state"] },
  creative_jobs: {
    column: "state",
    file: "storage/creative/transition.rs",
    writers: ["set_state"],
  },
  background_commands: {
    column: "state",
    file: "organizations/background.rs",
    writers: ["set_state"],
  },
};

function writerRanges(file, writers) {
  const source = productCode(file);
  const syntax = source.replace(
    /r(#+)"[\s\S]*?"\1|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\\n]|\\.)'|\/\/[^\n]*|\/\*[\s\S]*?\*\//gu,
    (token) => token.replace(/[^\n]/gu, (character) => " ".repeat(character.length)),
  );
  return [...syntax.matchAll(/^[\t ]*(?:pub(?:\([^)]*\))?\s+)?fn\s+(\w+)\s*[^\{]*\{/gmu)]
    .filter(([, name]) => writers.includes(name))
    .map((match) => {
      const start = match.index + match[0].length;
      let depth = 1;
      let end = start;
      for (; end < syntax.length && depth > 0; end++) {
        if (syntax[end] === "{") depth++;
        if (syntax[end] === "}") depth--;
      }
      return [start, end];
    });
}

function sqlTokens(sql) {
  return [
    ...sql.matchAll(
      /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|[\w]+|[(),.=]/gu,
    ),
  ]
    .map(([token]) => token.toLowerCase())
    .filter((token) => !token.startsWith("--") && !token.startsWith("/*"));
}

function identifier(token) {
  return token?.replace(/^["`\[]|["`\]]$/gu, "");
}

function setsColumn(tokens, start, column) {
  let depth = 0;
  let left = true;
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i];
    if (depth === 0 && ["where", "from", "returning", "order", "limit"].includes(token)) break;
    if (depth === 0 && token === ",") left = true;
    if (left && identifier(token) === column) return true;
    if (token === "(") depth++;
    if (token === ")") depth--;
    if (depth === 0 && token === "=") left = false;
  }
  return false;
}

function stateWrite(sql) {
  const tokens = sqlTokens(sql);
  let depth = 0;
  let start = 0;
  if (tokens[0] === "with") {
    start = tokens.findIndex((token) => {
      if (token === "(") depth++;
      if (token === ")") depth--;
      return depth === 0 && ["update", "insert", "replace"].includes(token);
    });
  }
  const operation = tokens[start];
  if (!["update", "insert", "replace"].includes(operation)) return undefined;
  let next = start + (tokens[start + 1] === "or" ? 3 : 1);
  if (tokens[next] === "into") next++;
  if (tokens[next + 1] === ".") next += 2;
  const table = identifier(tokens[next]);
  const owner = Object.hasOwn(STATE_OWNERS, table) ? STATE_OWNERS[table] : undefined;
  if (!owner) return undefined;
  const set = tokens.indexOf("set", next + 1);
  if (operation === "update") {
    return set !== -1 && setsColumn(tokens, set + 1, owner.column) ? table : undefined;
  }
  if (table !== "threads" || tokens[next + 1] !== "(") return table;
  const end = tokens.indexOf(")", next + 2);
  const columns = tokens.slice(next + 2, end).map(identifier);
  if (columns.includes(owner.column)) return table;
  const upsert = tokens.findIndex((token, i) => token === "update" && tokens[i - 1] === "do");
  return upsert !== -1 && setsColumn(tokens, tokens.indexOf("set", upsert) + 1, owner.column)
    ? table
    : undefined;
}

export function inspectStateWrites(files) {
  const stateWriters = [];
  for (const file of files) {
    if (SCHEMA_HOME.test(file.name)) continue;
    const ranges = new Map();
    for (const { sql, line, index } of statements(file)) {
      const table = stateWrite(sql);
      if (!table) continue;
      const owner = STATE_OWNERS[table];
      if (owner.file === file.name && !ranges.has(table)) {
        ranges.set(table, writerRanges(file, owner.writers));
      }
      const allowed = ranges.get(table)?.some(([start, end]) => start <= index && index < end);
      if (!allowed) stateWriters.push(`${file.name}:${line} ${table}.${owner.column}`);
    }
  }
  return { stateWriters };
}

export function inspectPlans(schema, files, largeTables = LARGE_TABLES) {
  const db = open(schema);
  const large = new Set(largeTables);
  const found = { largeTableScans: [], unusedIndexes: [], unpreparedSql: [] };
  const usedIndexes = new Set();
  for (const file of files) {
    const list = SCHEMA_HOME.test(file.name) ? [] : statements(file);
    for (const { sql } of list) {
      const isStatement = STATEMENT_START.test(sql) && /\b(?:from|into|set)\b|[(*]/iu.test(sql);
      if (!isStatement) continue;
      try {
        db.prepare(sql);
      } catch {
        found.unpreparedSql.push(`${file.name}: ${sql.replace(/\s+/gu, " ")}`);
      }
    }
    const queries = list.filter(({ sql }) => sql.length >= 18 && QUERY_START.test(sql));
    for (const query of queries) {
      let steps = [];
      try {
        steps = db.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).all();
      } catch {
        continue;
      }
      for (const step of steps) {
        const [, index] = step.detail.match(/USING (?:COVERING )?INDEX (\w+)/u) ?? [];
        if (index) usedIndexes.add(index);
        const [, table, rest] = step.detail.match(/^SCAN (\w+)(.*)$/u) ?? [];
        if (table && large.has(table) && !rest.includes("USING")) {
          found.largeTableScans.push(`${file.name}:${query.line} ${table}`);
        }
      }
    }
  }
  const indexes = db
    .prepare(
      "SELECT name,tbl_name FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL AND sql NOT LIKE 'CREATE UNIQUE%' ORDER BY rowid",
    )
    .all();
  for (const index of indexes) {
    const [first] = db.prepare(`PRAGMA index_info("${index.name}")`).all();
    const guardsDelete = foreignKeys(db, index.tbl_name).some(
      (key) => key.columns[0] === first?.name,
    );
    if (!guardsDelete && !usedIndexes.has(index.name)) found.unusedIndexes.push(index.name);
  }
  db.close();
  return found;
}

export function budgetProblems(found, budget) {
  const problems = [];
  for (const [rule, limit] of Object.entries(budget)) {
    const items = found[rule] ?? [];
    if (items.length > limit) {
      problems.push(`${rule}: ${items.length} found, budget ${limit}\n  ${items.join("\n  ")}`);
    } else if (items.length < limit) {
      problems.push(`${rule}: ${items.length} found, lower BUDGET.${rule} to ${items.length}`);
    }
  }
  return problems;
}

export function allowedSqlProblems(found, allowed) {
  const known = new Set(allowed.map(({ file, sql }) => `${file}: ${sql}`));
  const present = new Set(found);
  return [
    ...[...present]
      .filter((item) => !known.has(item))
      .map((item) => `unpreparedSql: does not compile against ${SNAPSHOT}\n  ${item}`),
    ...[...known]
      .filter((item) => !present.has(item))
      .map(
        (item) => `unpreparedSql: ${item}\n  compiles now or is gone: remove it from ${ALLOWED}`,
      ),
  ];
}

export async function allowedSql(root = process.cwd()) {
  return JSON.parse(await readFile(join(root, ALLOWED), "utf8"));
}

async function rustFiles(root) {
  const base = join(root, SOURCES);
  const rows = await readdir(base, { recursive: true, withFileTypes: true });
  const names = rows
    .filter((row) => row.isFile() && row.name.endsWith(".rs"))
    .map((row) => relative(base, join(row.parentPath, row.name)))
    .sort();
  return Promise.all(
    names.map(async (name) => ({ name, text: await readFile(join(base, name), "utf8") })),
  );
}

export async function inspectRepository(root) {
  const schema = await readFile(join(root, SNAPSHOT), "utf8");
  const files = await rustFiles(root);
  const examplesDir = join(root, "src-tauri", "examples");
  const examples = await readdir(examplesDir, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const exampleFiles = await Promise.all(
    examples
      .filter((entry) => entry.isFile() && entry.name.endsWith(".rs"))
      .map(async ({ name }) => ({
        name: `examples/${name}`,
        text: await readFile(join(examplesDir, name), "utf8"),
      })),
  );
  const tables = inspectSchema(schema);
  return {
    ...tables,
    ...inspectSources(files, tables.tables),
    ...inspectMigrations(files),
    ...inspectStateWrites([...files, ...exampleFiles]),
    ...inspectPlans(schema, files),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const found = await inspectRepository(process.cwd());
  if (process.argv.includes("--report")) {
    const counts = Object.entries(found).map(([rule, items]) => [rule, items.length]);
    console.log(JSON.stringify(Object.fromEntries(counts), null, 2));
    for (const rule of process.argv.slice(3))
      console.log(`${rule}\n  ${(found[rule] ?? []).join("\n  ")}`);
  }
  const problems = [
    ...budgetProblems(found, BUDGET),
    ...allowedSqlProblems(found.unpreparedSql, await allowedSql()),
  ];
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  const notes = ["fkWithoutIndex", "stateWithoutCheck", "unusedIndexes"].map(
    (rule) => `${rule} ${found[rule].length}`,
  );
  console.log(`Schema guard: 0 problem(s). Not enforced: ${notes.join(", ")}.`);
}
