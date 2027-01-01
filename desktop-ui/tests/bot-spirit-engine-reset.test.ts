import assert from "node:assert/strict";
import test from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";
import { type SpiritLayers, drawSpirit, spiritPose } from "../src/lib/bot-spirit.ts";

const DEFAULTS = {
  fillStyle: "#000000",
  strokeStyle: "#000000",
  lineWidth: 1,
  lineJoin: "miter",
  lineCap: "butt",
  globalAlpha: 1,
  globalCompositeOperation: "source-over",
  font: "10px sans-serif",
};
type Styles = typeof DEFAULTS;
const PAINTS = new Set(["fill", "stroke", "fillRect", "fillText", "drawImage"]);

function engineBackedContext() {
  let page: Styles = { ...DEFAULTS };
  let engine: Styles = { ...DEFAULTS };
  const pageStack: Styles[] = [];
  let engineStack: Styles[] = [];
  const painted: string[] = [];
  const calls: Record<string, (...args: unknown[]) => unknown> = {
    save() {
      pageStack.push({ ...page });
      engineStack.push({ ...engine });
    },
    restore() {
      page = pageStack.pop() ?? page;
      engine = engineStack.pop() ?? engine;
    },
    getTransform: () => ({ multiply: (matrix: unknown) => matrix }),
  };
  const context = new Proxy(
    {},
    {
      get(_, key: string) {
        if (key in DEFAULTS) return page[key as keyof Styles];
        if (calls[key]) return calls[key];
        if (PAINTS.has(key)) return () => painted.push(`${key} ${JSON.stringify(engine)}`);
        return () => undefined;
      },
      set(_, key: string, value: never) {
        const name = key as keyof Styles;
        if (!(key in DEFAULTS) || page[name] === value) return true;
        page = { ...page, [name]: value };
        engine = { ...engine, [name]: value };
        return true;
      },
    },
  );
  return {
    context: context as unknown as CanvasRenderingContext2D,
    painted,
    forgetEngineState() {
      engine = { ...DEFAULTS };
      engineStack = [];
      painted.length = 0;
    },
  };
}

test("a spirit is painted in the same colours after the engine forgets the drawing state the page still remembers", (t) => {
  const tokens: Record<string, string> = {
    "--spirit-coral": "#ff9a7a",
    "--spirit-coral-shade": "#e5735a",
    "--spirit-light": "#fff",
    "--spirit-dark": "#000",
  };
  const globals = globalThis as Record<string, unknown>;
  const before = ["document", "getComputedStyle", "DOMMatrix", "Path2D"].map(
    (name) => [name, globals[name]] as const,
  );
  t.after(() => {
    for (const [name, value] of before) {
      if (value === undefined) Reflect.deleteProperty(globals, name);
      else globals[name] = value;
    }
  });
  globals.document = { documentElement: { className: "engine-reset", dataset: {} } };
  globals.getComputedStyle = () => ({
    getPropertyValue: (name: string) => tokens[name] ?? "#123456",
  });
  globals.DOMMatrix = class {};
  globals.Path2D = class {
    ellipse() {}
  };

  for (const state of ["idle", "work", "sleep", "mail", "question", "love", "teary"] as const) {
    const visible = engineBackedContext();
    const body = engineBackedContext();
    const shade = engineBackedContext();
    const layers = {
      body: { width: 56, getContext: () => body.context },
      shade: { width: 56, getContext: () => shade.context },
    } as unknown as SpiritLayers;
    const draw = () =>
      drawSpirit(visible.context, 56, { tail: 0, color: "coral" }, spiritPose(state, 0.6), layers);
    const paints = () => [visible, body, shade].map((surface) => [...surface.painted]);

    draw();
    const first = paints();
    for (const surface of [visible, body, shade]) surface.forgetEngineState();
    draw();

    assert.match(first[0]?.[0] ?? "", /^fill .*"fillStyle":"#ffefea"/u, state);
    assert.deepEqual(paints(), first, state);
  }
});

test("still spirits are painted again when the window comes back, because the engine can drop a canvas without telling the page", async (t) => {
  const view = await renderComponent(t, {
    component: `<><BotAvatar spec={{ tail: 0, color: "coral" }} mood="idle" size={28} /><BotAvatar spec={{ tail: 1, color: "mint" }} mood="sleep" size={28} /></>`,
    setup: `
      import { BotAvatar, setBotMotionEnabled } from "./components/bot-avatar";
      const cleared = new Map();
      HTMLCanvasElement.prototype.getContext = function () {
        const canvas = this;
        return new Proxy({}, {
          get: (_, key) => {
            if (key === "getTransform") return () => ({ multiply: (matrix) => matrix });
            if (key === "clearRect") return () => cleared.set(canvas, (cleared.get(canvas) ?? 0) + 1);
            return () => undefined;
          },
          set: () => true,
        });
      };
      window.DOMMatrix = class {};
      window.Path2D = class { ellipse() {} };
      window.spiritPaints = () =>
        Array.from(document.querySelectorAll("canvas"), (canvas) => cleared.get(canvas) ?? 0);
      window.standStill = () => setBotMotionEnabled(false);
    `,
  });
  const w = view.doc.defaultView as unknown as Window & {
    spiritPaints: () => number[];
    standStill: () => void;
  };
  w.standStill();
  const paints = () => [...w.spiritPaints()];
  const paintedSince = (before: number[]) => paints().map((count, i) => count - before[i]);

  const beforeFocus = paints();
  assert.equal(beforeFocus.length, 2);
  w.dispatchEvent(new w.Event("focus"));
  assert.deepEqual(paintedSince(beforeFocus), [1, 1]);

  const beforeShown = paints();
  view.doc.dispatchEvent(new w.Event("visibilitychange"));
  assert.deepEqual(paintedSince(beforeShown), [1, 1]);
});
