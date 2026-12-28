import lists from "./recognition.json" with { type: "json" };

export function terms(key) {
  const { ko, en } = lists[key];
  return [...ko, ...en].join("|");
}

export function pagePatterns(patterns) {
  return Object.entries(patterns)
    .map(([name, pattern]) => `${name}: ${pattern}`)
    .join(", ");
}
