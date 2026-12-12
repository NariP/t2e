const cache = new Map<string, string>();
let theme = "";

export function themeColor(name: string) {
  const root = document.documentElement;
  const current = `${root.className}|${root.dataset.theme ?? ""}`;
  if (current !== theme) {
    cache.clear();
    theme = current;
  }
  let value = cache.get(name);
  if (value === undefined || value === "") {
    value = getComputedStyle(root).getPropertyValue(`--${name}`).trim();
    if (value) cache.set(name, value);
  }
  return value;
}
