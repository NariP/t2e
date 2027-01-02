export function freezeClock(now) {
  return (window) => {
    const Real = window.Date;
    window.Date = class extends Real {
      constructor(...args) {
        super(...(args.length ? args : [now]));
      }
      static now() {
        return now;
      }
    };
  };
}

export function uiClock({ minimum = 500, intervals = false, dates = false } = {}) {
  let now = 0;
  let next = -1;
  const timers = new Map();
  const attach = (window) => {
    const schedule = (name, repeat) => {
      const original = window[name].bind(window);
      window[name] = (fn, delay, ...args) => {
        if (!(Number(delay) >= minimum) || typeof fn !== "function")
          return original(fn, delay, ...args);
        const id = next--;
        timers.set(id, { fn, args, delay, at: now + delay, repeat, window });
        return id;
      };
    };
    const clear = (name) => {
      const original = window[name].bind(window);
      window[name] = (id) => {
        if (id < 0) timers.delete(id);
        else original(id);
      };
    };
    if (dates) {
      const Real = window.Date;
      const started = Real.now();
      window.Date = class extends Real {
        constructor(...args) {
          super(...(args.length ? args : [started + now]));
        }
        static now() {
          return started + now;
        }
      };
    }
    schedule("setTimeout", false);
    clear("clearTimeout");
    if (intervals) {
      schedule("setInterval", true);
      clear("clearInterval");
    }
    window.addEventListener("fixture-close", () => {
      for (const [id, timer] of timers) if (timer.window === window) timers.delete(id);
    });
  };
  const advance = async (ms) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers].sort(([, a], [, b]) => a.at - b.at)[0];
      if (!due || due[1].at > end) break;
      const [id, timer] = due;
      now = timer.at;
      if (timer.repeat) timer.at += timer.delay;
      else timers.delete(id);
      timer.fn(...timer.args);
      await new Promise((resolve) => setImmediate(resolve));
    }
    now = end;
  };
  return {
    attach,
    advance,
    scheduled: (delay) => [...timers.values()].some((t) => t.delay === delay),
  };
}
