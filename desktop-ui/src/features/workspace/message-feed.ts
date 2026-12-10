type ConversationContext = {
  used: number | null;
  window: number | null;
  input: number | null;
  cached: number | null;
};
export type Message = {
  id: number;
  role: "user" | "assistant" | "error" | "system";
  text: string;
  rating: string;
  feedback: string;
};

export type MessageCursor = { message: number; edit: number };
export type MessagePage = {
  suggestion?: number | null;
  context?: ConversationContext | null;
  cursor: MessageCursor;
  messages: Message[];
  more: boolean;
};

export function reconcileMessages(previous: Message[], incoming: Message[]): Message[] {
  if (!incoming.length) return previous;
  const known = new Map(previous.map((row) => [row.id, row]));
  let changed = false;
  for (const row of incoming) {
    const old = known.get(row.id);
    if (
      old &&
      old.role === row.role &&
      old.text === row.text &&
      old.rating === row.rating &&
      old.feedback === row.feedback
    )
      continue;
    known.set(row.id, row);
    changed = true;
  }
  return changed ? Array.from(known.values()).sort((a, b) => a.id - b.id) : previous;
}

export function readOnce<K, V>(read: (key: K) => Promise<V>) {
  const pending = new Map<K, Promise<V>>();
  return (key: K) => {
    const existing = pending.get(key);
    if (existing) return existing;
    const value = Promise.resolve().then(() => read(key));
    pending.set(key, value);
    const done = () => {
      pending.delete(key);
    };
    void value.then(done, done);
    return value;
  };
}

export type ListReply<T> = { revision: string; rows?: T[] };
export function readSummaries<T extends { id: string }>(
  load: (key: string, known?: string) => Promise<T[] | ListReply<T>>,
) {
  const snapshots = new Map<string, { revision?: string; rows: T[] }>();
  let generation = 0;
  const request = (epoch: number) =>
    readOnce(async (key: string) => {
      const prior = snapshots.get(key);
      const reply = await load(key, prior?.revision);
      const rows = Array.isArray(reply) ? reply : reply.rows;
      if (!rows) {
        if (prior && !Array.isArray(reply) && prior.revision === reply.revision) return prior.rows;
        throw Error("The workspace list changed. Refresh it again.");
      }
      if (epoch !== generation) return rows;
      const previous = prior?.rows;
      let value = rows;
      if (previous) {
        const byId = new Map(previous.map((row) => [row.id, row]));
        value = rows.map((row) => {
          const old = byId.get(row.id);
          return old && JSON.stringify(old) === JSON.stringify(row) ? old : row;
        });
        if (value.length === previous.length && value.every((r, i) => r === previous[i]))
          value = previous;
      }
      snapshots.delete(key);
      snapshots.set(key, {
        rows: value,
        revision: Array.isArray(reply) ? undefined : reply.revision,
      });
      if (snapshots.size > 12) {
        const oldest = snapshots.keys().next();
        if (!oldest.done) snapshots.delete(oldest.value);
      }
      return value;
    });
  let pending = request(generation);
  return Object.assign((key: string) => pending(key), {
    invalidate() {
      pending = request(++generation);
    },
  });
}
