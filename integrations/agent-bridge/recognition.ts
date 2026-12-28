import lists from "./recognition.json" with { type: "json" };

export function terms(key: keyof typeof lists) {
  const { ko, en } = lists[key];
  return [...ko, ...en].join("|");
}
