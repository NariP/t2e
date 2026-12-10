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
export function reviewedAddon(manifest: unknown, files: Record<string, unknown>) {
  const expected = JSON.stringify(canonical({ manifest, files }));
  return (item: InstalledBundle) =>
    !!item.origin && JSON.stringify(canonical(item.bundle)) === expected;
}
