export const PREFETCH_DELAY = 150;

interface Clock {
  set(run: () => void, delay: number): unknown;
  clear(timer: unknown): void;
}

const browserClock: Clock = {
  set: (run, delay) => window.setTimeout(run, delay),
  clear: (timer) => window.clearTimeout(timer as number),
};

export function prefetcher(send: (text: string) => void, clock: Clock = browserClock) {
  let timer: unknown = null;
  let sent = "";
  const stop = () => {
    if (timer !== null) clock.clear(timer);
    timer = null;
  };
  return {
    typed(text: string, composing: boolean) {
      stop();
      const wanted = text.trim();
      if (composing || !wanted || wanted === sent) return;
      timer = clock.set(() => {
        timer = null;
        sent = wanted;
        send(wanted);
      }, PREFETCH_DELAY);
    },
    stop,
  };
}
