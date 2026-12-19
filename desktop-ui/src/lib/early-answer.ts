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
  confidence?: string;
  basis?: string;
};

const PREFIX = "먼저 답 ·";

export function cleanEarlyDashes(text: string): string {
  return text
    .replaceAll(" — ", " - ")
    .replaceAll("—", "-")
    .replaceAll(" -- ", " - ")
    .replaceAll("--", "-");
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

function parseItems(content: string): {
  intro: string;
  items: EarlyAnswerItem[];
} {
  const matches = [...content.matchAll(/(?:^|\n|\s)(\d+[.)])\s+/g)];
  const firstMatch = matches[0];
  if (!firstMatch) {
    return { intro: cleanEarlyDashes(content), items: [] };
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
  if (!trimmed.startsWith(PREFIX)) return null;
  const afterPrefix = trimmed.slice(PREFIX.length).trim();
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
