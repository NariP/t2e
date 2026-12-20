export type InlineTrigger = {
  char: string;
  query: string;
  start: number;
  end: number;
  leading: boolean;
};

export function findTrigger(text: string, caret: number, chars: string): InlineTrigger | null {
  const before = text.slice(0, caret);
  const start = before.search(/\S*$/u);
  const word = before.slice(start);
  const char = word[0];
  if (!char || !chars.includes(char)) return null;
  const query = word.slice(1);
  if (/[@{}]/u.test(query)) return null;
  return { char, query, start, end: caret, leading: !before.slice(0, start).trim() };
}

export function replaceTrigger(text: string, trigger: InlineTrigger, insert: string) {
  const head = text.slice(0, trigger.start) + (insert ? `${insert} ` : "");
  return { text: head + text.slice(trigger.end).replace(/^ /u, ""), caret: head.length };
}

export function rankByName<T>(items: readonly T[], query: string, name: (item: T) => string) {
  const q = query.toLowerCase();
  if (!q) return [...items];
  const rank = (item: T) => {
    const value = name(item)
      .toLowerCase()
      .replace(/^[/$@]/u, "");
    if (value.startsWith(q)) return 0;
    return value.includes(q) ? 1 : 2;
  };
  return items
    .map((item, index) => ({ item, index, rank: rank(item) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.item);
}
