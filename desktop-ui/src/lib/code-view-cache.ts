export type KeptView<C, P> = { changes: C; path: string; pair: P | null };

export function createViewCache<C, P>(limit = 20) {
  const kept = new Map<string, KeptView<C, P>>();
  return {
    read: (key: string) => kept.get(key) ?? null,
    write(key: string, view: KeptView<C, P>) {
      kept.delete(key);
      kept.set(key, view);
      for (const oldest of kept.keys()) {
        if (kept.size <= limit) break;
        kept.delete(oldest);
      }
    },
  };
}
