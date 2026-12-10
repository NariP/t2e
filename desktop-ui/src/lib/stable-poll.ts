export function createStablePoll(
  ask: (command: string, args?: Record<string, unknown>) => Promise<unknown>,
  keep = 256,
) {
  const answers = new Map<string, { text: string; value: unknown }>();
  const flying = new Map<string, Promise<unknown>>();
  return function poll(command: string, args?: Record<string, unknown>): Promise<unknown> {
    const key = `${command}\0${JSON.stringify(args ?? {})}`;
    let request = flying.get(key);
    if (!request) {
      request = ask(command, args)
        .then((value) => {
          const text = JSON.stringify(value) ?? "";
          const last = answers.get(key);
          if (last && last.text === text) {
            answers.delete(key);
            answers.set(key, last);
            return last.value;
          }
          answers.delete(key);
          answers.set(key, { text, value });
          for (const old of answers.keys()) {
            if (answers.size <= keep) break;
            answers.delete(old);
          }
          return value;
        })
        .finally(() => {
          flying.delete(key);
        });
      flying.set(key, request);
    }
    return request;
  };
}
