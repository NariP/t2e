import type { Text } from "@/features/organizations/language";

export type EarlyAnswerItem = {
  index?: string;
  label?: string;
  description: string;
};

export type EarlyAnswer = {
  task: string;
  intro: string;
  items: EarlyAnswerItem[];
  plan?: string;
  planKind?: "remaining";
  confidence?: string;
  basis?: string;
  caveats?: string[];
};

const LEGACY_KOREAN = { prefix: "먼저 답 ·", direct: "직접 확인", inferred: "추정" };

export type EvidenceKind = "direct" | "inferred";

export const evidenceLabels = (t: Text): Record<EvidenceKind, string> => ({
  direct: t("Checked directly", "직접 확인"),
  inferred: t("Inferred", "추정"),
});

function evidenceKind(confidence: string): EvidenceKind | undefined {
  if (confidence === "direct" || confidence === LEGACY_KOREAN.direct) return "direct";
  if (confidence === "inferred" || confidence === LEGACY_KOREAN.inferred) return "inferred";
  return undefined;
}

export function evidenceBadge(t: Text, answer: EarlyAnswer) {
  if (!answer.confidence) return undefined;
  const kind = evidenceKind(answer.confidence);
  if (!kind) return { label: answer.confidence, isDirect: false };
  return { label: evidenceLabels(t)[kind], isDirect: kind === "direct" };
}

export const planLabel = (t: Text, answer: EarlyAnswer) =>
  answer.planKind === "remaining" ? t("Still to check", "남은 확인") : undefined;
const CARD_RE = /^([^\n]*)\n```t2e-early-answer\s*\n([\s\S]*?)\n```$/;

export function cleanEarlyDashes(text: string): string {
  return text
    .replaceAll(" — ", " - ")
    .replaceAll("—", "-")
    .replaceAll(" -- ", " - ")
    .replaceAll("--", "-");
}

function asCleanString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = cleanEarlyDashes(value.trim());
  return trimmed || undefined;
}

function headingTask(heading: string): string {
  const dot = heading.indexOf("·");
  return cleanEarlyDashes(dot === -1 ? heading.trim() : heading.slice(dot + 1).trim());
}

function parseJsonCard(text: string): EarlyAnswer | null {
  const match = CARD_RE.exec(text);
  if (!match?.[2]) return null;
  const fallbackTask = headingTask(match[1] ?? "");
  let raw: unknown;
  try {
    raw = JSON.parse(match[2]);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const rawItems = Array.isArray(record.items) ? record.items : [];
  const items: EarlyAnswerItem[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const detail = asCleanString(item.detail) ?? asCleanString(item.description);
    if (!detail) continue;
    const label = asCleanString(item.label);
    items.push({ index: String(items.length + 1), label, description: detail });
  }
  const rawCaveats = Array.isArray(record.caveats) ? record.caveats : [];
  const caveats = rawCaveats.map(asCleanString).filter((v): v is string => Boolean(v));
  const planKind = asCleanString(record.planKind);
  return {
    task: asCleanString(record.task) ?? fallbackTask,
    intro: asCleanString(record.lead) ?? asCleanString(record.intro) ?? "",
    items,
    plan: asCleanString(record.plan),
    ...(planKind === "remaining" && { planKind }),
    confidence: asCleanString(record.confidence),
    basis: asCleanString(record.basis),
    caveats: caveats.length > 0 ? caveats : undefined,
  };
}

function splitEvidence(text: string): {
  body: string;
  confidence?: string;
  basis?: string;
} {
  const lineMatch = /\n근거\s*:\s*([^\n]+)$/.exec(text);
  const inlineMatch = lineMatch ? null : /\s+근거\s*:\s*([^\n]+)$/.exec(text);
  const match = lineMatch ?? inlineMatch;
  if (!match || match.index === undefined) return { body: text };
  const rawEvidence = cleanEarlyDashes((match[1] ?? "").trim());
  const dotIndex = rawEvidence.indexOf("·");
  const confidence = dotIndex === -1 ? rawEvidence : rawEvidence.slice(0, dotIndex).trim();
  const basis = dotIndex === -1 ? undefined : rawEvidence.slice(dotIndex + 1).trim();
  return {
    body: text.slice(0, match.index).trim(),
    confidence: confidence || undefined,
    basis: basis || undefined,
  };
}

function splitPlan(text: string): { content: string; plan?: string } {
  const match = /(?:^|\n|\s)수정\s*계획\s*:\s*([\s\S]+)$/.exec(text);
  if (!match || match.index === undefined) return { content: text };
  return {
    content: text.slice(0, match.index).trim(),
    plan: cleanEarlyDashes((match[1] ?? "").trim()) || undefined,
  };
}

function parseItemBody(raw: string, index?: string): EarlyAnswerItem {
  const cleaned = cleanEarlyDashes(raw.trim());
  const sep = /\s+=\s+|\s+-\s+|:\s+/.exec(cleaned);
  if (!sep || sep.index === undefined || sep.index === 0 || sep.index > 64) {
    return { index, description: cleaned };
  }
  const label = cleaned.slice(0, sep.index).trim();
  const description = cleaned.slice(sep.index + sep[0].length).trim();
  if (!description) return { index, description: cleaned };
  return { index, label, description };
}

function parseLabelColonItems(content: string): {
  intro: string;
  items: EarlyAnswerItem[];
} | null {
  const pattern = /(?:^|(?<=[.!?])\s+)([가-힣A-Za-z0-9][가-힣A-Za-z0-9\s·/_()-]{0,28}):\s+/g;
  const matches = [...content.matchAll(pattern)].filter((m) => {
    const label = (m[1] ?? "").trim();
    return label.length >= 2 && !/^https?$/i.test(label);
  });
  if (matches.length < 2) return null;
  const first = matches[0];
  if (!first || first.index === undefined) return null;
  const intro = cleanEarlyDashes(content.slice(0, first.index).trim());
  const items: EarlyAnswerItem[] = [];
  for (let i = 0; i < matches.length; i++) {
    const current = matches[i];
    if (!current || current.index === undefined) continue;
    const label = cleanEarlyDashes((current[1] ?? "").trim());
    const start = current.index + current[0].length;
    const nextStart = matches[i + 1]?.index ?? content.length;
    const description = cleanEarlyDashes(content.slice(start, nextStart).trim());
    if (description) {
      items.push({ index: String(items.length + 1), label, description });
    }
  }
  if (items.length < 2) return null;
  return { intro, items };
}

function parseItems(content: string): {
  intro: string;
  items: EarlyAnswerItem[];
} {
  const matches = [...content.matchAll(/(?:^|\n|\s)(\d+[.)])\s+/g)];
  const firstMatch = matches[0];
  if (!firstMatch) {
    return parseLabelColonItems(content) ?? { intro: cleanEarlyDashes(content), items: [] };
  }
  const firstStart = firstMatch.index ?? 0;
  const intro = cleanEarlyDashes(content.slice(0, firstStart).trim());
  const items: EarlyAnswerItem[] = [];
  for (let i = 0; i < matches.length; i++) {
    const current = matches[i];
    if (!current) continue;
    const start = (current.index ?? 0) + current[0].length;
    const nextStart = matches[i + 1]?.index ?? content.length;
    const slice = content.slice(start, nextStart).trim();
    const index = (current[1] ?? "").replace(/[.)]/g, "") || undefined;
    if (slice) items.push(parseItemBody(slice, index));
  }
  return { intro, items };
}

export function parseEarlyAnswer(text: string): EarlyAnswer | null {
  const trimmed = text.trim();
  const jsonCard = parseJsonCard(trimmed);
  if (jsonCard) return jsonCard;
  if (!trimmed.startsWith(LEGACY_KOREAN.prefix)) return null;
  const afterPrefix = trimmed.slice(LEGACY_KOREAN.prefix.length).trim();
  if (!afterPrefix) return null;

  const { body: withoutEvidence, confidence, basis } = splitEvidence(afterPrefix);
  const newlineIdx = withoutEvidence.indexOf("\n");
  let task = "";
  let body = "";
  if (newlineIdx !== -1) {
    task = cleanEarlyDashes(withoutEvidence.slice(0, newlineIdx).trim());
    body = withoutEvidence.slice(newlineIdx + 1).trim();
  } else {
    const inlineColon = /:\s*(?=\d+[.)]\s)/.exec(withoutEvidence);
    if (inlineColon && inlineColon.index !== undefined) {
      task = cleanEarlyDashes(withoutEvidence.slice(0, inlineColon.index).trim());
      body = withoutEvidence.slice(inlineColon.index + inlineColon[0].length).trim();
    } else {
      task = cleanEarlyDashes(withoutEvidence);
    }
  }

  const { content, plan } = splitPlan(body);
  const { intro, items } = parseItems(content);
  return { task, intro, items, plan, confidence, basis };
}
