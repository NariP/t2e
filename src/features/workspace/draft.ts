export function createDraftWriter(
  write: (id: string, text: string) => Promise<void>,
  report: (error: unknown) => void,
  delay = 250,
) {
  const pending = new Map<string, { text: string; timer: ReturnType<typeof setTimeout> }>();
  const active = new Map<string, Promise<void>>();
  function flush(id: string): Promise<void> {
    const previous = active.get(id) ?? Promise.resolve();
    const draft = pending.get(id);
    if (!draft) return previous;
    clearTimeout(draft.timer);
    pending.delete(id);
    const task = previous.catch(() => {}).then(() => write(id, draft.text));
    active.set(id, task);
    const finish = () => {
      if (active.get(id) === task) active.delete(id);
    };
    void task.then(finish, finish);
    return task;
  }
  function change(id: string, text: string) {
    const existing = pending.get(id);
    if (existing) clearTimeout(existing.timer);
    pending.set(id, {
      text,
      timer: setTimeout(() => {
        void flush(id).catch(report);
      }, delay),
    });
  }
  return { flush, change };
}
