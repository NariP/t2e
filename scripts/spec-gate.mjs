import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { RUST_TEST_FILE, inTests } from "./rust-test-code.mjs";

const PRIVATE_DOC_RE =
  /^(?:plans\/|\.agents\/|docs\/spec\/|(?:AGENTS|GOAL|SPEC|CLAUDE|GEMINI)\.md$)/iu;
const PRODUCT_SRC_RE =
  /^(?:src-tauri\/src|desktop-ui\/src|integrations\/[^/]+\/src|addons\/[^/]+\/src)\//u;
const TEST_FILE_RE =
  /(?:^tests\/|^quality\/rust-properties\/tests\/|^src-tauri\/tests\/|^(?:integrations\/[^/]+|desktop-ui)\/tests\/|\.(?:test|spec)\.[cm]?[jt]sx?$)/u;
const isTestFile = (file) => TEST_FILE_RE.test(file) || RUST_TEST_FILE.test(file);
const NO_TEST_RE = /^No-Test:[ \t]*(.*)$/imu;

function stripCodeFromMarkdown(text) {
  return text.replace(/```[\s\S]*?```/gu, "").replace(/`[^`\n]*`/gu, "");
}

function collectMarkdownLinks(text) {
  const cleaned = stripCodeFromMarkdown(text);
  const links = [];
  for (const match of cleaned.matchAll(/\[[^\]]*\]\(([^)]+)\)/gu)) {
    const raw = match[1].trim().split(/\s+/u)[0];
    if (!raw || raw.startsWith("#") || /^(?:https?:|mailto:|data:|tel:)/iu.test(raw)) continue;
    const withoutQuery = raw.split("#")[0].split("?")[0];
    if (withoutQuery) links.push(withoutQuery);
  }
  return links;
}

function extractSpecActiveFeatureIds(specText) {
  const [activeSection] = specText.split(/^###\s+5\.x\b/mu);
  const ids = [];
  const seen = new Set();
  for (const match of activeSection.matchAll(/^\|\s*`?(N-\d+|F\d+-\d+)`?\s*\|/gmu)) {
    const id = match[1];
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

export function markdownLines(text) {
  let fence = null;
  return (text.match(/[^\n]*\n|[^\n]+$/gu) ?? []).map((line) => {
    const [, marks, rest] = line.match(/^ {0,3}(`{3,}|~{3,})(.*)/u) ?? [];
    if (fence) {
      if (marks?.startsWith(fence) && !rest.trim()) fence = null;
      return { line, code: true };
    }
    if (marks && !(marks[0] === "`" && rest.includes("`"))) {
      fence = marks;
      return { line, code: true };
    }
    return { line, code: false };
  });
}

export function shardIds(text) {
  const rows = [];
  const acceptance = new Set();
  let excluded = false;
  for (const { line, code } of markdownLines(text)) {
    if (code) continue;
    if (/^#{1,2}\s/u.test(line)) excluded = false;
    if (/^###\s+5\.x\b/u.test(line)) excluded = true;
    if (excluded) continue;
    const row = line.match(/^\|\s*`?(N-\d+|F\d+-\d+|AC-\d+)`?\s*\|/u);
    if (row) rows.push(row[1]);
    for (const [id] of line.matchAll(/(?<![\w-])AC-\d+(?![\w-])/gu)) acceptance.add(id);
  }
  return { rows, features: rows.filter((id) => !id.startsWith("AC-")), acceptance };
}

export function inspectShardIds(shards, { features = [], acceptance = [] }, label = "docs/spec") {
  const errors = [];
  const scoped = new Set(features);
  const holders = new Map();
  const mentioned = new Set();
  for (const { file, text } of shards) {
    const ids = shardIds(text);
    for (const id of ids.rows) holders.set(id, [...(holders.get(id) ?? []), file]);
    for (const id of ids.acceptance) mentioned.add(id);
  }
  for (const id of holders.keys())
    if (!id.startsWith("AC-") && !scoped.has(id))
      errors.push(`${label} active feature "${id}" is missing from release-scope.json`);
  for (const id of features)
    if (!holders.has(id))
      errors.push(`release-scope.json feature "${id}" is missing from ${label} active tables`);
  for (const id of acceptance)
    if (!mentioned.has(id))
      errors.push(`release-scope.json acceptance "${id}" is missing from ${label}`);
  for (const [id, files] of holders)
    if (files.length > 1)
      errors.push(`${label} defines "${id}" more than once: ${files.join(", ")}`);
  return errors;
}

async function shardNames(root) {
  const dir = resolve(root, "docs/spec");
  if (!existsSync(dir)) return [];
  return (await readdir(dir)).filter((name) => name.endsWith(".md")).sort();
}

function linkPath(link) {
  try {
    return decodeURIComponent(link);
  } catch {
    return link;
  }
}

async function inspectLinks(root, name, hasSpec) {
  const docPath = resolve(root, name);
  const errors = [];
  const targets = new Set();
  for (const link of collectMarkdownLinks(await readFile(docPath, "utf8"))) {
    const path = linkPath(link);
    const target = path.startsWith("/")
      ? resolve(root, path.slice(1))
      : resolve(dirname(docPath), path);
    const relTarget = relative(root, target).replaceAll("\\", "/");
    targets.add(relTarget.normalize("NFC"));
    if (!hasSpec && PRIVATE_DOC_RE.test(relTarget)) continue;
    if (!existsSync(target)) errors.push(`${name} has broken link target: ${link}`);
  }
  return { errors, targets };
}

async function inspectShardDocs(root, names, scope) {
  const errors = [];
  const files = names.filter((name) => name !== "README.md");
  if (files.length === names.length) {
    errors.push("docs/spec/README.md index is missing");
  } else {
    const index = await inspectLinks(root, "docs/spec/README.md", true);
    errors.push(...index.errors);
    for (const file of files)
      if (!index.targets.has(`docs/spec/${file}`.normalize("NFC")))
        errors.push(`docs/spec/README.md does not link shard: ${file}`);
  }
  const shards = await Promise.all(
    files.map(async (file) => ({
      file,
      text: await readFile(resolve(root, "docs/spec", file), "utf8"),
    })),
  );
  return [...errors, ...inspectShardIds(shards, scope)];
}

export function extractSpecRefs(message) {
  const refs = [];
  for (const match of message.matchAll(/^Spec-Ref:\s*(.+)$/gimu)) {
    for (const token of match[1].split(/[\s,]+/u)) {
      const id = token.trim();
      if (id) refs.push(id);
    }
  }
  return refs;
}

export async function inspectSpecIntegrity(root = process.cwd()) {
  const errors = [];
  const shards = await shardNames(root);
  const hasMonolith = existsSync(resolve(root, "SPEC.md"));
  const hasSpec = hasMonolith || shards.length > 0;
  const scopePath = resolve(root, "quality/release-scope.json");
  if (!existsSync(scopePath)) {
    return {
      errors: ["Missing quality/release-scope.json"],
      scopeIds: new Set(),
      hasSpec,
    };
  }

  let scope;
  try {
    scope = JSON.parse(await readFile(scopePath, "utf8"));
  } catch (err) {
    return {
      errors: [`Invalid quality/release-scope.json: ${err.message}`],
      scopeIds: new Set(),
      hasSpec,
    };
  }

  const featureIds = Array.isArray(scope.features) ? scope.features : [];
  const acceptanceIds = Array.isArray(scope.acceptance) ? scope.acceptance : [];
  const qualityIds = Array.isArray(scope.quality) ? scope.quality : [];
  const excludedIds = Array.isArray(scope.excluded) ? scope.excluded : [];
  const scopeIds = new Set();

  for (const [groupName, list] of [
    ["features", featureIds],
    ["acceptance", acceptanceIds],
    ["quality", qualityIds],
  ]) {
    const groupSeen = new Set();
    for (const id of list) {
      if (groupSeen.has(id) || scopeIds.has(id)) {
        errors.push(`Duplicate scope ID "${id}" in ${groupName}`);
      }
      groupSeen.add(id);
      scopeIds.add(id);
    }
  }

  for (const id of excludedIds) {
    if (scopeIds.has(id)) {
      errors.push(`Excluded ID "${id}" also appears in active release-scope.json`);
    }
  }

  const sourceTestsPath = resolve(root, "quality/source-tests.json");
  if (!existsSync(sourceTestsPath)) {
    errors.push("Missing quality/source-tests.json");
  } else {
    try {
      const entries = JSON.parse(await readFile(sourceTestsPath, "utf8"));
      if (!Array.isArray(entries)) {
        errors.push("quality/source-tests.json must be an array");
      } else {
        for (const [index, entry] of entries.entries()) {
          if (!entry.file || !existsSync(resolve(root, entry.file))) {
            errors.push(
              `quality/source-tests.json[${index}] references missing file: ${entry.file}`,
            );
          }
          if (!Array.isArray(entry.ids) || entry.ids.length === 0) {
            errors.push(
              `quality/source-tests.json[${index}] (${entry.file ?? "unknown"}) has empty ids`,
            );
            continue;
          }
          for (const id of entry.ids) {
            if (!scopeIds.has(id)) {
              errors.push(
                `quality/source-tests.json[${index}] (${entry.file}) references unknown scope ID "${id}"`,
              );
            }
          }
        }
      }
    } catch (err) {
      errors.push(`Invalid quality/source-tests.json: ${err.message}`);
    }
  }

  const docsDir = resolve(root, "docs");
  if (existsSync(docsDir)) {
    const docEntries = (await readdir(docsDir)).filter((name) => name.endsWith(".md"));
    for (const docName of docEntries)
      errors.push(...(await inspectLinks(root, `docs/${docName}`, hasSpec)).errors);
  }

  if (hasMonolith) {
    const specText = await readFile(resolve(root, "SPEC.md"), "utf8");
    const specFeatures = extractSpecActiveFeatureIds(specText);
    const specSet = new Set(specFeatures);
    const scopeFeatureSet = new Set(featureIds);
    for (const id of specFeatures) {
      if (!scopeFeatureSet.has(id)) {
        errors.push(`SPEC.md active feature "${id}" is missing from release-scope.json`);
      }
    }
    for (const id of featureIds) {
      if (!specSet.has(id)) {
        errors.push(`release-scope.json feature "${id}" is missing from SPEC.md active tables`);
      }
    }
  }

  if (shards.length > 0) {
    errors.push(
      ...(await inspectShardDocs(root, shards, {
        features: featureIds,
        acceptance: acceptanceIds,
      })),
    );
  }

  return { errors, scopeIds, hasSpec, isSplit: !hasMonolith && hasSpec };
}

export function changedLines(diff) {
  const changed = new Map();
  let file = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) file = null;
    const named = /^\+\+\+ b\/(.+)$/u.exec(line);
    if (named) {
      file = named[1];
      changed.set(file, []);
    }
    const hunk = file && /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u.exec(line);
    if (!hunk) continue;
    const start = Number(hunk[1]);
    const size = hunk[2] === undefined ? 1 : Number(hunk[2]);
    for (let i = 0; i < (size || 2); i++) changed.get(file).push(start + i);
  }
  return changed;
}

function stagedInlineTests(stagedFiles, git) {
  const files = stagedFiles.filter(
    (file) => file.endsWith(".rs") && PRODUCT_SRC_RE.test(file) && !isTestFile(file),
  );
  if (!files.length) return [];
  const diff = git(["diff", "--cached", "-U0", "--no-color", "--diff-filter=AM", "--", ...files]);
  return [...changedLines(diff)]
    .filter(([file, lines]) => inTests(file, git(["show", `:${file}`]), lines))
    .map(([file]) => file);
}

export function inspectCommitGovernance({
  stagedFiles,
  message,
  scopeIds,
  hasSpec,
  inlineTests = [],
}) {
  const errors = [];
  const refs = extractSpecRefs(message);
  for (const ref of refs) {
    if (!scopeIds.has(ref)) {
      errors.push(`Unknown Spec-Ref ID "${ref}" not found in quality/release-scope.json`);
    }
  }

  const firstLine =
    message.split(/\r?\n/u).find((line) => line.trim() && !line.trim().startsWith("#")) ?? "";
  const isFeat = /^Feat(?:\([^)]+\))?:/iu.test(firstLine);
  const isFix = /^Fix(?:\([^)]+\))?:/iu.test(firstLine);
  const touchesProductSrc = stagedFiles.some(
    (file) => PRODUCT_SRC_RE.test(file) && !isTestFile(file),
  );

  if (!touchesProductSrc || (!isFeat && !isFix)) {
    return { errors };
  }

  const hasValidRef = refs.length > 0 && errors.length === 0;
  const hasStagedSpec = stagedFiles.some(
    (file) => file === "SPEC.md" || file.startsWith("docs/spec/"),
  );
  const hasStagedTest = stagedFiles.some(isTestFile) || inlineTests.length > 0;
  const untested = NO_TEST_RE.exec(message)?.[1].trim();

  if (isFeat && hasSpec && !hasStagedSpec && !hasValidRef) {
    errors.push(
      "Feat commits modifying product source must stage SPEC.md or include a valid `Spec-Ref: <ID>` trailer",
    );
  }

  if (!hasStagedTest && !untested) {
    errors.push(
      `${isFeat ? "Feat" : "Fix"} commits modifying product source must change a test. If nothing can be tested, say why in a \`No-Test: <reason>\` trailer`,
    );
  } else if (!hasStagedTest && untested.length < 20) {
    errors.push("No-Test needs the reason nothing can be tested, as a sentence");
  }

  return { errors };
}

async function runCli() {
  const root = process.cwd();
  const integrity = await inspectSpecIntegrity(root);
  const errors = [...integrity.errors];

  const msgFlagIdx = process.argv.indexOf("--commit-msg");
  if (msgFlagIdx !== -1) {
    const msgFile = process.argv[msgFlagIdx + 1];
    if (!msgFile) {
      errors.push("--commit-msg requires a commit message file path");
    } else {
      const { execFileSync } = await import("node:child_process");
      const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 26 });
      const stagedFiles = git(["diff", "--cached", "--name-only", "-z"])
        .split("\0")
        .filter(Boolean);
      const message = await readFile(resolve(root, msgFile), "utf8");
      const gov = inspectCommitGovernance({
        stagedFiles,
        message,
        scopeIds: integrity.scopeIds,
        hasSpec: integrity.hasSpec,
        inlineTests: stagedInlineTests(stagedFiles, git),
      });
      errors.push(...gov.errors);
    }
  }

  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
    return;
  }

  const present = integrity.isSplit ? "split" : "present";
  process.stdout.write(
    `Spec integrity gate passed (${integrity.scopeIds.size} scope IDs, spec=${integrity.hasSpec ? present : "open-source"}).\n`,
  );
}

if (import.meta.main) {
  await runCli();
}
