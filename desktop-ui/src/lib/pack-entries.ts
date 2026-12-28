export const PLACE = /\{(\w+)\}/gu;

function names(sentence: string) {
  return [...new Set(Array.from(sentence.matchAll(PLACE), (match) => match[1]))].sort().join(",");
}

export function packEntries(entries: Record<string, string>) {
  const translations = new Map<string, string>();
  for (const [sentence, translation] of Object.entries(entries)) {
    if (names(sentence) === names(translation)) translations.set(sentence, translation);
  }
  return translations;
}
