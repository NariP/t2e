import lists from "./recognition.json" with { type: "json" };

for (const [key, { ko, en }] of Object.entries(lists)) {
  const items = [...ko, ...en];
  if (!items.length || items.some((value) => !value.trim()))
    throw new Error(`Empty recognition list: ${key}`);
}

export function terms(key) {
  const { ko, en } = lists[key];
  return [...ko, ...en].join("|");
}

export function pagePatterns(patterns) {
  return Object.entries(patterns)
    .map(([name, pattern]) => `${name}: ${pattern}`)
    .join(", ");
}
