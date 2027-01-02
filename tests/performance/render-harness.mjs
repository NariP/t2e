import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Script } from "node:vm";
import { JSDOM } from "jsdom";
import { compileReact } from "../../scripts/react-compiler.mjs";
import { buildUi as build } from "../support/ui.mjs";

const src = resolve("desktop-ui/src");
const compiledModules = new Map();

function compiledModule(path) {
  if (!compiledModules.has(path)) {
    compiledModules.set(
      path,
      readFile(path, "utf8").then((source) => compileReact(path, source)),
    );
  }
  return compiledModules.get(path);
}

const literal = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

export const countRenders = (name) => (real) =>
  `import { memo } from "react";
import { ${name} as Real } from ${JSON.stringify(real)};
const memoised = Real.$$typeof === Symbol.for("react.memo");
const render = memoised ? Real.type : Real;
function Counted(props) {
  globalThis.renders.${name} = (globalThis.renders.${name} ?? 0) + 1;
  return render(props);
}
export const ${name} = memoised ? memo(Counted, Real.compare) : Counted;`;

export const renderCounters = (counters) =>
  Object.fromEntries(
    Object.entries(counters).map(([file, name]) => [
      file,
      (real) => `export * from ${JSON.stringify(real)};\n${countRenders(name)(real)}`,
    ]),
  );

export const sessionFixture = (fields = {}) => ({
  id: "s1",
  projectId: "p1",
  provider: "codex",
  title: "Thread",
  kind: "",
  status: "idle",
  archived: false,
  reviewOnly: false,
  model: null,
  effort: null,
  remoteId: null,
  settingsHistory: [],
  activities: [],
  messages: [],
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...fields,
});

export async function bundleScreen(exports, stubs = {}) {
  const entry = Object.entries(exports)
    .map(([name, from]) => `export { ${name} } from ${JSON.stringify(from)};`)
    .join("\n");
  const result = await build({
    stdin: {
      contents: `import { createElement, useRef } from "react";\nimport { flushSync } from "react-dom";\nimport { createRoot } from "react-dom/client";\nexport { createElement, createRoot, flushSync, useRef };\n${entry}`,
      resolveDir: src,
      loader: "ts",
    },
    alias: { "@": src },
    bundle: true,
    write: false,
    format: "iife",
    globalName: "renderedScreen",
    jsx: "automatic",
    logLevel: "error",
    loader: {
      ".css": "empty",
      ".webp": "dataurl",
      ".png": "dataurl",
      ".svg": "dataurl",
      ".woff2": "empty",
      ".md": "text",
    },
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.MODE": '"test"',
      "import.meta.env.DEV": "false",
    },
    plugins: [
      {
        name: "stub-modules",
        setup(b) {
          for (const file of Object.keys(stubs)) {
            const module = file.replace(/\.tsx?$/, "");
            b.onResolve(
              { filter: new RegExp(`(^@|\\.)/(.*/)?${literal(module.split("/").at(-1))}$`) },
              (args) =>
                resolve(args.resolveDir, args.path.replace(/^@/, src)).endsWith(module)
                  ? { path: file, namespace: "stub" }
                  : undefined,
            );
          }
          b.onLoad({ filter: /.*/, namespace: "stub" }, ({ path }) => ({
            contents: stubs[path](resolve(src, path)),
            resolveDir: src,
            loader: "js",
          }));
        },
      },
      {
        name: "react-compiler",
        setup(b) {
          b.onLoad({ filter: /desktop-ui\/src\/.*\.tsx?$/ }, async ({ path }) => {
            const compiled = await compiledModule(path);
            return { contents: compiled.code, loader: path.endsWith(".tsx") ? "tsx" : "ts" };
          });
        },
      },
    ],
  });
  return result.outputFiles[0].text;
}

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}

export function mountScreen(code, { height = 0 } = {}) {
  const dom = new JSDOM(
    '<!doctype html><html lang="en"><body><div id="root"></div></body></html>',
    {
      url: "https://fixture.invalid/",
      runScripts: "outside-only",
      pretendToBeVisual: true,
    },
  );
  const w = dom.window;
  const blocked = () => {
    throw new Error("Unexpected external transport");
  };
  Object.assign(w, {
    fetch: blocked,
    XMLHttpRequest: blocked,
    WebSocket: blocked,
    EventSource: blocked,
    isTauri: true,
    __TAURI_INTERNALS__: { invoke: () => new Promise(() => {}) },
    ResizeObserver: Observer,
    IntersectionObserver: Observer,
    structuredClone,
    renders: {},
  });
  w.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
  w.Element.prototype.scrollIntoView = () => {};
  if (height)
    for (const name of ["clientHeight", "offsetHeight"])
      Object.defineProperty(w.HTMLElement.prototype, name, {
        configurable: true,
        get: () => height,
      });
  new Script(code).runInContext(dom.getInternalVMContext());
  const screen = w.renderedScreen;
  const root = screen.createRoot(w.document.getElementById("root"));
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  return {
    window: w,
    doc: w.document,
    screen,
    renders: w.renders,
    settle,
    async render(component, props) {
      root.render(screen.createElement(screen[component], props));
      await settle();
    },
    reset() {
      for (const key of Object.keys(w.renders)) w.renders[key] = 0;
    },
    async type(input, value) {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set;
      setter.call(input, value);
      input.dispatchEvent(new w.Event("input", { bubbles: true }));
      await settle();
    },
    close() {
      root.unmount();
      w.close();
    },
  };
}
