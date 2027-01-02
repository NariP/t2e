import { optionalRead } from "./error-text.ts";
import type { PendingDecision } from "./ipc.generated";

export type DecisionOption = { label: string; description?: string };
export type DecisionQuestionItem = {
  id?: string;
  question: string;
  header?: string;
  options?: DecisionOption[];
};
export type DecisionRow = Pick<PendingDecision, "id" | "prompt" | "kind" | "choices"> & {
  questions?: unknown[];
};

function parseOptions(raw: unknown): DecisionOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const options: DecisionOption[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const label = item.trim();
      if (label) options.push({ label });
    } else if (item && typeof item === "object" && "label" in item) {
      const label = typeof item.label === "string" ? item.label.trim() : "";
      if (!label) continue;
      const description =
        "description" in item && typeof item.description === "string" && item.description.trim()
          ? item.description
          : undefined;
      options.push(description ? { label, description } : { label });
    }
  }
  return options.length > 0 ? options : undefined;
}

export function decisionQuestions(d: DecisionRow): DecisionQuestionItem[] | undefined {
  if (d.kind !== "question") return undefined;
  const fallbackOptions = d.choices.map((label) => ({ label }));
  if (Array.isArray(d.questions) && d.questions.length > 0) {
    const parsed: DecisionQuestionItem[] = [];
    for (const item of d.questions) {
      if (!item || typeof item !== "object" || !("question" in item)) continue;
      const question = typeof item.question === "string" ? item.question.trim() : "";
      if (!question) continue;
      const header =
        "header" in item && typeof item.header === "string" && item.header.trim()
          ? item.header.trim()
          : undefined;
      const options = "options" in item ? parseOptions(item.options) : undefined;
      parsed.push({
        question,
        ...(header ? { header } : {}),
        ...(options ? { options } : {}),
      });
    }
    const first = parsed[0];
    if (first && parsed.length === 1 && !first.options && fallbackOptions.length > 0) {
      return [{ ...first, options: fallbackOptions }];
    }
    if (parsed.length > 0) return parsed;
  }
  return [{ id: d.id, question: d.prompt, options: fallbackOptions }];
}

export function formatDecisionAnswer(
  allow: boolean,
  answers?: Record<string, string | string[]>,
): string {
  if (!allow) return "deny";
  const entries: [string, string][] = [];
  for (const [key, raw] of Object.entries(answers ?? {})) {
    const value = Array.isArray(raw)
      ? raw
          .map((item) => item.trim())
          .filter(Boolean)
          .join(", ")
      : String(raw ?? "").trim();
    if (value) entries.push([key, value]);
  }
  if (entries.length === 0) return "approve";
  const single = entries[0];
  if (entries.length === 1 && single) return single[1];
  return JSON.stringify(Object.fromEntries(entries));
}

export async function answerWithRefresh(
  send: () => Promise<unknown>,
  refresh: () => Promise<unknown>,
) {
  try {
    await send();
  } finally {
    await optionalRead(refresh());
  }
}
