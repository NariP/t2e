export function withSharedRecords<T extends { id: string }>(
  own: T[],
  shared: T[],
): (T & { shared?: boolean })[] {
  const ids = new Set(own.map((row) => row.id));
  return [
    ...own,
    ...shared.filter((row) => !ids.has(row.id)).map((row) => ({ ...row, shared: true })),
  ];
}
