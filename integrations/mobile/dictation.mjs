export function phoneDictation({ Speech, current, read, write, error }) {
  let active = null;
  function stop() {
    const recorder = active;
    active = null;
    if (recorder) recorder.abort();
  }
  function start(language) {
    stop();
    const thread = current();
    if (!thread) return;
    if (!Speech) {
      error("Speech input is unavailable in this browser.");
      return;
    }
    const recorder = new Speech();
    active = recorder;
    const base = read();
    recorder.lang = language;
    recorder.continuous = false;
    recorder.interimResults = true;
    recorder.onresult = (event) => {
      if (active !== recorder || thread !== current()) return;
      const text = Array.from(event.results)
        .map((r) => r[0].transcript)
        .join(" ");
      if (text) write(`${base}${base && !/\s$/u.test(base) ? " " : ""}${text}`);
    };
    recorder.onerror = (event) => {
      if (active === recorder && event.error !== "aborted") error(`Speech input: ${event.error}`);
    };
    recorder.onend = () => {
      if (active === recorder) active = null;
    };
    try {
      recorder.start();
    } catch (e) {
      active = null;
      error(String(e));
    }
  }
  return { start, stop };
}
