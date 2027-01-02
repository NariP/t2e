export interface InstalledBundle {
  origin?: unknown;
  bundle: unknown;
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
const withoutTitles = (entries: unknown) =>
  Array.isArray(entries)
    ? entries.map((entry) => {
        if (!entry || typeof entry !== "object") return entry;
        const { titles: _titles, ...rest } = entry as Record<string, unknown>;
        return rest;
      })
    : entries;
function beforePerLanguageNames(manifest: unknown): unknown {
  if (!manifest || typeof manifest !== "object") return manifest;
  const { names: _names, ...rest } = manifest as Record<string, unknown>;
  if ("panels" in rest) rest.panels = withoutTitles(rest.panels);
  if ("headers" in rest) rest.headers = withoutTitles(rest.headers);
  return rest;
}
export function reviewedAddon(manifest: unknown, files: Record<string, unknown>) {
  const expected = new Set(
    [manifest, beforePerLanguageNames(manifest)].map((form) =>
      JSON.stringify(canonical({ manifest: form, files })),
    ),
  );
  return (item: InstalledBundle) =>
    !!item.origin && expected.has(JSON.stringify(canonical(item.bundle)));
}
