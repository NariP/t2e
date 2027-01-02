import lists from "./recognition.json" with { type: "json" };

export type Key = keyof typeof lists;
for (const [name, { ko, en }] of Object.entries(lists)) {
  const entries = [...ko, ...en];
  if (!entries.length || entries.some((word) => !word.trim()))
    throw new Error(`Invalid recognition list: ${name}`);
}

export function words(key: Key) {
  return [...lists[key].ko, ...lists[key].en];
}

const escapeTerm = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

function englishTerm(word: string) {
  const start = /^\w/u.test(word) ? String.raw`\b` : "";
  const end = /\w$/u.test(word) ? String.raw`\b` : "";
  return start + escapeTerm(word) + end;
}

export function terms(key: Key, language?: "en" | "ko") {
  const { ko, en } = lists[key];
  const patterns: string[] = [];
  if (language !== "en") patterns.push(...ko.map(escapeTerm));
  if (language !== "ko") patterns.push(...en.map(englishTerm));
  return patterns.length ? `(?:${patterns.join("|")})` : "(?!)";
}
