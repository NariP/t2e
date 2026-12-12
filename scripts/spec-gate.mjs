import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";

const PRIVATE_DOC_RE = /^(?:plans\/|\.agents\/|(?:AGENTS|GOAL|SPEC|CLAUDE|GEMINI)\.md$)/iu;
const PRODUCT_SRC_RE =
  /^(?:src-tauri\/src|desktop-ui\/src|integrations\/[^/]+\/src|addons\/[^/]+\/src)\//u;
const TEST_FILE_RE =
  /(?:^tests\/|^quality\/rust-properties\/tests\/|^src-tauri\/tests\/|^integrations\/[^/]+\/tests\/|\.(?:test|spec)\.[cm]?[jt]sx?$)/u;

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
  const scopePath = resolve(root, "quality/release-scope.json");
  if (!existsSync(scopePath)) {
    return {
      errors: ["Missing quality/release-scope.json"],
      scopeIds: new Set(),
      hasSpec: existsSync(resolve(root, "SPEC.md")),
    };
  }

  let scope;
  try {
    scope = JSON.parse(await readFile(scopePath, "utf8"));
  } catch (err) {
    return {
      errors: [`Invalid quality/release-scope.json: ${err.message}`],
      scopeIds: new Set(),
      hasSpec: existsSync(resolve(root, "SPEC.md")),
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

  const hasSpec = existsSync(resolve(root, "SPEC.md"));
  const docsDir = resolve(root, "docs");
  if (existsSync(docsDir)) {
    const docEntries = (await readdir(docsDir)).filter((name) => name.endsWith(".md"));
    for (const docName of docEntries) {
      const docPath = resolve(docsDir, docName);
      const docText = await readFile(docPath, "utf8");
      for (const link of collectMarkdownLinks(docText)) {
        const targetAbs = link.startsWith("/")
          ? resolve(root, link.slice(1))
          : resolve(dirname(docPath), link);
        const relTarget = relative(root, targetAbs).replaceAll("\\", "/");
        if (!hasSpec && PRIVATE_DOC_RE.test(relTarget)) continue;
        if (!existsSync(targetAbs)) {
          errors.push(`docs/${docName} has broken link target: ${link}`);
        }
      }
    }
  }

  if (hasSpec) {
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

  return { errors, scopeIds, hasSpec };
}

export function inspectCommitGovernance({ stagedFiles, message, scopeIds, hasSpec }) {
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
    (file) => PRODUCT_SRC_RE.test(file) && !TEST_FILE_RE.test(file),
  );

  if (!touchesProductSrc || (!isFeat && !isFix)) {
    return { errors };
  }

  const hasValidRef = refs.length > 0 && errors.length === 0;
  const hasStagedSpec = stagedFiles.includes("SPEC.md");
  const hasStagedTest = stagedFiles.some((file) => TEST_FILE_RE.test(file));

  if (isFeat) {
    if (hasSpec) {
      if (!hasStagedSpec && !hasValidRef) {
        errors.push(
          "Feat commits modifying product source must stage SPEC.md or include a valid `Spec-Ref: <ID>` trailer",
        );
      }
    } else if (!hasStagedTest && !hasValidRef) {
      errors.push(
        "Feat commits modifying product source must include a staged test or valid `Spec-Ref: <ID>` trailer",
      );
    }
  }

  if (isFix && !hasStagedTest && !hasStagedSpec && !hasValidRef) {
    errors.push(
      hasSpec
        ? "Fix commits modifying product source must include a staged regression test, staged SPEC.md update, or valid `Spec-Ref: <ID>` trailer"
        : "Fix commits modifying product source must include a staged regression test or valid `Spec-Ref: <ID>` trailer",
    );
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
      const stagedFiles = execFileSync("git", ["diff", "--cached", "--name-only", "-z"], {
        encoding: "utf8",
      })
        .split("\0")
        .filter(Boolean);
      const message = await readFile(resolve(root, msgFile), "utf8");
      const gov = inspectCommitGovernance({
        stagedFiles,
        message,
        scopeIds: integrity.scopeIds,
        hasSpec: integrity.hasSpec,
      });
      errors.push(...gov.errors);
    }
  }

  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
    return;
  }

  process.stdout.write(
    `Spec integrity gate passed (${integrity.scopeIds.size} scope IDs, spec=${integrity.hasSpec ? "present" : "open-source"}).\n`,
  );
}

if (import.meta.main) {
  await runCli();
}
