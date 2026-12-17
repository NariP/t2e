import DATA from "../knowledge/workflows.json" with { type: "json" };
import { ValueError } from "./runtime.mjs";
import { pageFunctions } from "./shared-page.mjs";

const compile = (pattern) => new RegExp(pyRegex(pattern));
export function pyRegex(pattern) {
  return String(pattern)
    .replace(/\(\?P<([A-Za-z_][A-Za-z0-9_]*)>/g, "(?<$1>")
    .replace(/\(\?P=([A-Za-z_][A-Za-z0-9_]*)\)/g, "\\k<$1>");
}
const fullmatch = (pattern, text) => new RegExp(`^(?:${pyRegex(pattern)})$`).test(text);

export function loadDocument(document) {
  if (JSON.stringify(document).length > 262144)
    throw new ValueError("Browser workflow knowledge is too large");
  if (document?.schemaVersion !== 1 || !Array.isArray(document?.workflows))
    throw new ValueError("Unsupported browser workflow knowledge schema");
  const ids = new Set();
  for (const rule of document.workflows) {
    if (ids.has(rule.id) || rule.version < 1)
      throw new ValueError("Duplicate or invalid workflow version");
    ids.add(rule.id);
    if (!rule.match?.length || !rule.entities.types?.length)
      throw new ValueError("Workflow needs an explicit scope and entity types");
    const kinds = new Set(rule.entities.types.map((item) => item.type));
    if (!kinds.has(rule.entities.defaultType)) throw new ValueError("Unknown default entity type");
    for (const match of rule.match) {
      if (!match.hosts?.length || match.hosts.some((host) => !fullmatch("[a-z0-9.-]+", host)))
        throw new ValueError("Workflow requires exact host names");
      compile(match.pathPattern);
    }
    for (const route of rule.entities.routes) {
      compile(route.pathPattern);
      if (!kinds.has(route.type)) throw new ValueError("Unknown route entity type");
    }
    for (const pattern of [
      rule.entities.idPattern,
      rule.entities.textIdPattern,
      rule.table.cellPattern,
      rule.table.nameFieldPattern,
      rule.review.deferredValuePattern,
      ...[
        "labelPattern",
        "protectedLabelPattern",
        "openingLabelPattern",
        "draftPattern",
        "publishedPattern",
      ].map((key) => rule.commit[key]),
    ]) {
      compile(pattern);
    }
    const columns = rule.review.columns;
    if (
      !(columns.count >= 2 && columns.count <= 12) ||
      ["selection", "name", "change", "error"].some(
        (key) => !(columns[key] >= 0 && columns[key] < columns.count),
      )
    ) {
      throw new ValueError("Invalid review columns");
    }
    if (rule.commit.scriptPolicy !== "structured-only")
      throw new ValueError("Publication workflows require structured actions");
  }
  return document;
}

export const DOCUMENT = loadDocument(DATA);

function parse(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export function workflow(url, required = false) {
  const parsed = parse(url);
  const matches = DOCUMENT.workflows.filter(
    (rule) =>
      parsed &&
      ["http:", "https:"].includes(parsed.protocol) &&
      rule.match.some(
        (match) =>
          match.hosts.includes(parsed.hostname) && compile(match.pathPattern).test(parsed.pathname),
      ),
  );
  if (matches.length > 1)
    throw new ValueError("Ambiguous browser workflow knowledge; nothing executed");
  if (required && !matches.length)
    throw new ValueError("No verified publication workflow for this page; nothing published");
  return matches[0] ?? null;
}

export function entityType(url, rule) {
  const path = parse(url)?.pathname ?? "";
  return (
    rule.entities.routes.find((route) => compile(route.pathPattern).test(path))?.type ??
    rule.entities.defaultType
  );
}

export function accountId(url, rule) {
  const values = parse(url)?.searchParams.getAll(rule.commit.scopeQuery).filter(Boolean) ?? [];
  return values.length === 1 ? values[0] : "";
}

export function ledgerScope(url, rule) {
  if (workflow(url, true).id !== rule.id) throw new ValueError("Workflow scope changed");
  return rule.id;
}

export const WORKFLOW_RUNTIME = pageFunctions(DOCUMENT).workflow;
