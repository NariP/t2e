import { createContext, runInContext } from "node:vm";

export function pageHost() {
  let now = 0;
  const pages = new Map();
  const calls = [];
  function load(key, raw) {
    const url = new URL(raw);
    const video = {
      position: 0,
      started: null,
      duration: 240,
      volume: 1,
      muted: false,
      loop: false,
      ended: false,
      dataset: {},
      get paused() {
        return this.started === null;
      },
      get currentTime() {
        return Math.min(
          this.duration,
          this.position + (this.started === null ? 0 : now - this.started),
        );
      },
      set currentTime(value) {
        this.position = value;
        if (this.started !== null) this.started = now;
      },
      play() {
        if (this.started === null) this.started = now;
        return Promise.resolve();
      },
      pause() {
        this.position = this.currentTime;
        this.started = null;
      },
    };
    const watching = url.pathname === "/watch";
    const document = {
      title: `Track ${url.searchParams.get("v") ?? ""} - YouTube`,
      head: { append() {} },
      createElement: () => ({ id: "", textContent: "", remove() {} }),
      getElementById: () => null,
      querySelector: (selector) => (selector === "video" && watching ? video : null),
      querySelectorAll: () => [],
    };
    const location = { href: url.href, pathname: url.pathname };
    const page = {
      url: url.href,
      video,
      context: createContext({ document, location, URL, window: {}, sessionStorage: undefined }),
    };
    pages.set(key, page);
    return page;
  }
  const key = (org, tab) => `${org}\n${tab}`;
  const commands = {
    browser_control: ({ request }) => {
      calls.push(["browser_control", request]);
      if (!request.tab) return null;
      const id = key(request.org, request.tab);
      if (request.kind === "close") pages.delete(id);
      else if (request.url && pages.get(id)?.url !== new URL(request.url).href)
        load(id, request.url);
      return null;
    },
    addon_page_script: ({ request }) => {
      calls.push(["addon_page_script", request]);
      const page = pages.get(key(request.org, request.tab));
      if (!page) throw new Error("페이지 탭을 먼저 열어 주세요.");
      if (request.exclusive)
        for (const other of pages.values()) if (other !== page) other.video.pause();
      const result = runInContext(
        `(()=>{const run=(${request.source}\n);return run(${JSON.stringify(request.input)});})()`,
        page.context,
      );
      return JSON.parse(JSON.stringify(result ?? null));
    },
  };
  return {
    commands,
    calls,
    pages: () => [...pages.values()],
    advance: (seconds) => {
      now += seconds;
    },
  };
}
