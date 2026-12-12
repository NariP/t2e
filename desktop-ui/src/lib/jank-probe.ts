type Mark = { at: number; kind: string; ms?: number };
type Block = {
  at: string;
  ms: number;
  typing: boolean;
  hidden: boolean;
  focused: boolean;
  recent: string[];
  last?: string;
  upS: number;
};
const marks: Mark[] = [];
const blocks: Block[] = [];
const keys = { count: 0, slow: 0, worst: 0, total: 0, buckets: [0, 0, 0, 0, 0] };
let lastKey = 0;
let dirty = false;
let started = false;
export function mark(kind: string, ms?: number) {
  if (!started) return;
  marks.push({ at: performance.now(), kind, ms });
  if (marks.length > 80) marks.splice(0, marks.length - 80);
}
function last(now: number) {
  const m = marks[marks.length - 1];
  return m && now - m.at >= 1500 ? `${Math.round((m.at - now) / 1000)}s ${m.kind}` : undefined;
}
function where(target: EventTarget | null) {
  const el =
    target instanceof Element
      ? (target.closest("button,a,[role],summary,label,input,textarea,select") ?? target)
      : null;
  if (!el) return "";
  const role = el.getAttribute("role");
  const cls = typeof el.className === "string" ? el.className.split(/\s+/)[0] : "";
  return el.tagName.toLowerCase() + (role ? `[${role}]` : "") + (cls ? `.${cls}` : "");
}
function recent(now: number) {
  return marks
    .filter((m) => now - m.at < 1500)
    .slice(-14)
    .map(
      (m) =>
        `${Math.round(m.at - now)}ms ${m.kind}${m.ms === undefined ? "" : ` ${Math.round(m.ms)}ms`}`,
    );
}
let domAt = 0;
let domLast: Record<string, unknown> = {};
const size = (el: Element) => el.querySelectorAll("*").length + 1;
const label = (el: Element) =>
  el.tagName.toLowerCase() +
  (el.id ? `#${el.id}` : "") +
  (typeof el.className === "string" && el.className ? `.${el.className.split(" ")[0]}` : "");
function biggest() {
  let el: Element = document.body;
  let total = size(el);
  for (;;) {
    const heavy = [...el.children].find((child) => size(child) > total * 0.7);
    if (!heavy) break;
    el = heavy;
    total = size(el);
  }
  const rows = (root: Element) =>
    [...root.children]
      .map((child) => [label(child), size(child)] as const)
      .sort((x, y) => y[1] - x[1])
      .slice(0, 6);
  const first = rows(el);
  const inner = el.children.length ? [...el.children].sort((x, y) => size(y) - size(x))[0] : null;
  return {
    at: label(el),
    parts: first.map(([name, n]) => `${name} ${n}`),
    inside: inner ? rows(inner).map(([name, n]) => `${name} ${n}`) : [],
  };
}
function paneLayout() {
  const row = document.querySelector(".project-panes");
  if (!row) return null;
  const box = (el: Element) => {
    const r = el.getBoundingClientRect();
    return {
      el: label(el),
      left: Math.round(r.left),
      right: Math.round(r.right),
      client: (el as HTMLElement).clientWidth,
      scroll: (el as HTMLElement).scrollWidth,
      overflowX: getComputedStyle(el).overflowX,
    };
  };
  const chain = [];
  for (let el: Element | null = row; el && el !== document.documentElement; el = el.parentElement)
    chain.push(box(el));
  return {
    window: window.innerWidth,
    scrollLeft: (row as HTMLElement).scrollLeft,
    panes: [...row.children].map(box),
    chain,
  };
}
function domSize() {
  const now = performance.now();
  if (domAt && now - domAt < 60000) return domLast;
  domAt = now;
  const count = (q: string) => document.querySelectorAll(q).length;
  const roots = [...document.querySelectorAll("[hidden]")].filter(
    (el) => !el.parentElement?.closest("[hidden]"),
  );
  const all = count("*");
  const hidden = roots.reduce((n, el) => n + el.querySelectorAll("*").length, 0);
  const hiddenTop = roots
    .map((el) => [label(el), size(el)] as const)
    .sort((x, y) => y[1] - x[1])
    .slice(0, 5)
    .map(([name, n]) => `${name} ${n}`);
  domLast = {
    paneRow: paneLayout(),
    where: biggest(),
    hiddenTop,
    svgNodes: count("svg, svg *"),
    nodes: all,
    hiddenNodes: hidden,
    panels: count(".workbench-tab-body"),
    panes: count("[data-desk-pane]"),
    messages: count(".work-message"),
    canvases: count("canvas"),
    terminals: count(".xterm"),
    images: count("img"),
  };
  return domLast;
}
function latencyBucket(ms: number) {
  if (ms < 16) return 0;
  if (ms < 50) return 1;
  if (ms < 100) return 2;
  if (ms < 250) return 3;
  return 4;
}

export function startJankProbe(save: (value: unknown) => void): () => void {
  if (started || typeof window === "undefined") return () => {};
  started = true;
  const offs: (() => void)[] = [];
  const listen = (
    target: EventTarget,
    type: string,
    handler: (event: Event) => void,
    capture = false,
  ) => {
    target.addEventListener(type, handler, capture);
    offs.push(() => target.removeEventListener(type, handler, capture));
  };
  const every = (work: () => void, ms: number) => {
    const timer = setInterval(work, ms);
    offs.push(() => clearInterval(timer));
  };
  const TICK = 20;
  let expected = performance.now() + TICK;
  every(() => {
    const now = performance.now();
    const late = now - expected;
    expected = now + TICK;
    if (late < 80 || document.hidden) return;
    blocks.push({
      at: new Date().toISOString(),
      ms: Math.round(late),
      typing: now - late - lastKey < 400 || now - lastKey < 400,
      hidden: document.hidden,
      focused: document.hasFocus(),
      recent: recent(now),
      last: last(now),
      upS: Math.round(now / 1000),
    });
    if (blocks.length > 150) blocks.splice(0, blocks.length - 150);
    dirty = true;
  }, TICK);
  listen(document, "pointerdown", (e) => mark(`press:${where(e.target)}`), true);
  listen(
    document,
    "keydown",
    (event) => {
      const e = event as KeyboardEvent;
      if (e.key.length > 1 || e.metaKey || e.ctrlKey)
        mark(`shortcut:${e.metaKey || e.ctrlKey ? "mod+" : ""}${e.key.length > 1 ? e.key : "key"}`);
    },
    true,
  );
  listen(window, "focus", () => mark("window:focus"));
  listen(document, "visibilitychange", () =>
    mark(`window:${document.hidden ? "hidden" : "shown"}`),
  );
  let resized = 0;
  listen(window, "resize", () => {
    const now = performance.now();
    if (now - resized > 500) {
      resized = now;
      mark("window:resize");
    }
  });
  listen(
    document,
    "input",
    (e) => {
      const el = e.target as HTMLElement | null;
      if (!el || (el.tagName !== "TEXTAREA" && el.tagName !== "INPUT")) return;
      const t0 = performance.now();
      lastKey = t0;
      mark("key");
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const ms = performance.now() - t0;
          keys.count++;
          keys.total += ms;
          keys.worst = Math.max(keys.worst, Math.round(ms));
          const bucket = latencyBucket(ms);
          keys.buckets[bucket] = (keys.buckets[bucket] ?? 0) + 1;
          if (ms >= 100) keys.slow++;
          dirty = true;
        }),
      );
    },
    true,
  );
  every(() => {
    if (!dirty) return;
    dirty = false;
    save({
      savedAt: new Date().toISOString(),
      keys: { ...keys, averageMs: keys.count ? Math.round(keys.total / keys.count) : 0 },
      dom: domSize(),
      blocks,
    });
  }, 10000);
  return () => {
    for (const off of offs) off();
    started = false;
  };
}
