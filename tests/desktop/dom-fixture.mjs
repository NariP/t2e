import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Script } from "node:vm";
import { build } from "esbuild";
export { build as buildUi, transformSync as transformUi } from "esbuild";
import { JSDOM } from "jsdom";
import { waitScale } from "./wait-scale.mjs";
export async function buildDesktop(replaced = {}) {
  if (process.env.T2E_TEST_UI_BUNDLE && !Object.keys(replaced).length)
    return readFile(process.env.T2E_TEST_UI_BUNDLE, "utf8");
  const bundle = await build({
    entryPoints: [resolve("desktop-ui/src/bootstrap.ts")],
    alias: { "@": resolve("desktop-ui/src"), ...replaced },
    bundle: true,
    write: false,
    format: "iife",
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
  });
  return bundle.outputFiles[0].text;
}
export const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
export function buttons(doc, wait) {
  const within = (root) => (typeof root === "function" ? root() : root) ?? doc();
  const button = (name, root) =>
    wait(
      () =>
        [...within(root).querySelectorAll("button")].find(
          (el) =>
            (el.getAttribute("aria-label") === name || el.textContent.trim() === name) &&
            !el.disabled,
        ),
      name,
    );
  const click = async (name, root) => {
    (await button(name, root)).click();
    await nextTask();
  };
  return { button, click };
}
export async function waitFor(read, description, { timeout = 30000, interval = 25, doc } = {}) {
  const deadline = Date.now() + timeout * waitScale;
  for (;;) {
    const match = await read();
    if (match) return match;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  const context = doc ? `. ${doc.body.textContent.slice(-1000)}` : "";
  throw Error(`Timed out waiting for ${description}${context}`);
}
export function mountDesktop(
  code,
  profile,
  {
    events = false,
    path = "/",
    visible = false,
    storage = {},
    configureWindow,
    language = "ko",
  } = {},
) {
  const dom = new JSDOM(
    `<!doctype html><html lang="${language}"><body><div id="root"></div></body></html>`,
    {
      url: new URL(path, "https://fixture.invalid").href,
      runScripts: "outside-only",
      pretendToBeVisual: true,
    },
  );
  const w = dom.window;
  const external = [];
  const blocked = () => {
    external.push(true);
    throw new Error("Unexpected external transport");
  };
  Object.assign(w, {
    fetch: blocked,
    XMLHttpRequest: blocked,
    WebSocket: blocked,
    EventSource: blocked,
    isTauri: true,
    __TAURI_INTERNALS__: { invoke: profile.invoke },
  });
  const callbacks = new Map();
  const listeners = new Map();
  if (events) {
    let id = 0;
    w.__TAURI_INTERNALS__ = {
      transformCallback(fn) {
        callbacks.set(++id, fn);
        return id;
      },
      invoke(command, args) {
        if (command === "plugin:event|listen") {
          listeners.set(args.handler, args.event);
          return Promise.resolve(args.handler);
        }
        if (command === "plugin:event|unlisten") return Promise.resolve();
        return profile.invoke(command, args);
      },
    };
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener(_, id) {
        listeners.delete(id);
        callbacks.delete(id);
      },
    };
  }
  function emit(event, payload) {
    for (const [id, name] of [...listeners])
      if (name === event) callbacks.get(id)?.({ event, id, payload });
  }
  w.navigator.sendBeacon = blocked;
  const ports = [];
  let closed = false;
  class LocalChannel extends MessageChannel {
    constructor() {
      super();
      ports.push(this.port1, this.port2);
      if (closed) for (const port of ports.splice(0)) port.close();
    }
  }
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  class Visible extends Observer {
    constructor(callback) {
      super();
      this.callback = callback;
    }
    observe(target) {
      queueMicrotask(() => this.callback?.([{ target, isIntersecting: true }], this));
    }
    disconnect() {
      this.callback = null;
    }
  }
  Object.assign(w, {
    MessageChannel: LocalChannel,
    TextEncoder,
    TextDecoder,
    structuredClone,
    ResizeObserver: Observer,
    IntersectionObserver: visible ? Visible : Observer,
  });
  if (visible)
    for (const [name, size] of [
      ["clientWidth", 1000],
      ["clientHeight", 800],
    ])
      Object.defineProperty(w.HTMLElement.prototype, name, { configurable: true, get: () => size });
  w.Element.prototype.scrollIntoView ??= () => {};
  w.Element.prototype.scrollTo ??= () => {};
  w.scrollTo = () => {};
  w.matchMedia ??= () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
  for (const [key, value] of Object.entries(storage)) w.localStorage.setItem(key, value);
  configureWindow?.(w);
  new Script(code).runInContext(dom.getInternalVMContext());
  const doc = w.document;
  const find = (fn, name) => waitFor(fn, name, { interval: 12, doc });
  const { button, click } = buttons(() => doc, find);
  const type = (el, value, event = "input") => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value);
    el.dispatchEvent(new w.Event(event, { bubbles: true }));
  };
  async function field(label, value) {
    const input = await find(() => {
      const control = [...doc.querySelectorAll("label")].find(
        (el) => el.firstChild?.textContent.trim() === label,
      )?.control;
      if (!control || control.disabled) return null;
      if (
        control.tagName === "SELECT" &&
        ![...control.options].some((option) => option.value === String(value) && !option.disabled)
      )
        return null;
      return control;
    }, label);
    type(input, value, input.tagName === "SELECT" ? "change" : "input");
    return input;
  }
  return {
    doc,
    emit,
    find,
    button,
    click,
    type,
    field,
    close: () => {
      closed = true;
      try {
        w.dispatchEvent(new w.Event("fixture-close"));
        dom.window.close();
      } finally {
        for (const port of ports.splice(0)) port.close();
      }
      assert.deepEqual(external, []);
    },
  };
}
