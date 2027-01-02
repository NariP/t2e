import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { configure, within } from "@testing-library/dom";
import { userEvent } from "@testing-library/user-event";
import { JSDOM } from "jsdom";
import { buildUi, mountDesktop } from "../desktop/dom-fixture.mjs";
import { waitScale } from "../desktop/wait-scale.mjs";

export { buildUi, mountDesktop, transformUi, waitFor } from "../desktop/dom-fixture.mjs";

configure({ asyncUtilTimeout: 30000 * waitScale });

const src = fileURLToPath(new URL("../../desktop-ui/src", import.meta.url));
const LOADERS = {
  ".css": "empty",
  ".webp": "dataurl",
  ".png": "dataurl",
  ".svg": "dataurl",
  ".woff2": "empty",
  ".md": "text",
};

export function fakeCommands(responses, fallback) {
  return async (command, args) => {
    if (Object.hasOwn(responses, command)) return responses[command](args);
    if (fallback) return fallback(command, args);
    throw Error(`Unexpected fixture command: ${command}`);
  };
}

export async function bundleUi(
  contents,
  { plugins = [], loader = {}, replace = {}, development = false } = {},
) {
  const bundle = await buildUi({
    stdin: { resolveDir: src, loader: "tsx", contents },
    plugins,
    alias: { "@": src, ...replace },
    bundle: true,
    write: false,
    jsx: "automatic",
    loader: { ...LOADERS, ...loader },
    define: {
      "process.env.NODE_ENV": development ? '"development"' : '"production"',
      "import.meta.env.DEV": "false",
      "import.meta.env.MODE": '"test"',
    },
  });
  return bundle.outputFiles[0].text;
}

const componentSource = ({ setup = "", component }) => `
  import { act, StrictMode } from "react";
  import { createRoot } from "react-dom/client";
  ${setup}
  window.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.getElementById("root"));
  window.flush = act;
  window.closePanel = () => act(async () => root.unmount());
  window.ready = act(async () => root.render(<StrictMode>${component}</StrictMode>));
`;

const bundleComponent = ({ plugins, loader, replace, ...source }) =>
  bundleUi(componentSource(source), { plugins, loader, replace, development: true });

async function mountComponent(
  t,
  code,
  { invoke, language, events, storage, path, configureWindow },
) {
  const view = mountDesktop(code, { invoke }, { language, events, storage, path, configureWindow });
  t.after(() => view.close());
  await view.doc.defaultView.ready;
  let user;
  return {
    ...view,
    screen: within(view.doc.body),
    get user() {
      user ??= userEvent.setup({ document: view.doc, delay: null });
      return user;
    },
  };
}

export async function renderComponent(t, options) {
  return mountComponent(t, await bundleComponent(options), options);
}

export const bundleModule = (source, options) =>
  bundleUi(
    `
      import React, { act } from "react";
      import { createRoot } from "react-dom/client";
      ${source}
      window.IS_REACT_ACT_ENVIRONMENT = true;
      const roots = [];
      window.renderInto = (target, Component, props) => {
        const root = createRoot(target);
        roots.push(root);
        act(() => root.render(React.createElement(Component, props)));
        return root;
      };
      window.unmountAll = () =>
        act(() => {
          for (const root of roots.splice(0)) root.unmount();
        });
    `,
    { ...options, development: true },
  );

export function mountModule(t, code, { invoke = async () => null, native = false } = {}) {
  const view = mountDesktop(
    code,
    { invoke },
    {
      configureWindow: (window) => {
        window.isTauri = native;
      },
    },
  );
  const window = view.doc.defaultView;
  t.after(() => {
    window.unmountAll();
    view.close();
  });
  return { window, mod: { ...window.mod, renderInto: window.renderInto } };
}

export function languageCases(
  cases,
  { invoke = () => null, labelMatches = (shown, label) => shown === label } = {},
) {
  for (const item of cases) {
    let code;
    for (const language of ["en", "ko"])
      test(`the ${item.name} speaks the display language (${language})`, async (t) => {
        code ??= bundleComponent(item);
        const view = await mountComponent(t, await code, {
          invoke: item.invoke ?? invoke,
          language,
        });
        if (item.open)
          await view.user.click(view.screen.getByRole("button", { name: item.open[language] }));
        const words = item[language];
        const body = () => view.doc.body.textContent ?? "";
        const labels = () =>
          [...view.doc.querySelectorAll("[aria-label]")].map((node) =>
            node.getAttribute("aria-label"),
          );
        const named = (label) => labels().some((shown) => labelMatches(shown, label));
        const started = (start) => labels().some((shown) => shown?.startsWith(start));
        await view.find(
          () =>
            words.text.every((word) => body().includes(word)) &&
            (words.labels ?? []).every(named) &&
            (words.labelStarts ?? []).every(started),
          item.name,
        );
        const shown = body();
        for (const word of words.text) assert.ok(shown.includes(word), word);
        for (const label of words.labels ?? []) assert.ok(named(label), label);
        for (const start of words.labelStarts ?? []) assert.ok(started(start), start);
      });
  }
}

const SHOWN_ATTRIBUTES = ["aria-label", "placeholder", "title"];
const HANGUL = /[\uac00-\ud7a3]/u;
const TWO_ORGANIZATIONS = `
  import { setOrganizations } from "./lib/orgs";
  setOrganizations([{ id: "personal", name: "Personal" }, { id: "work", name: "Work" }]);
`;

function screenOptions(screen, language, { setup = TWO_ORGANIZATIONS, host } = {}) {
  return {
    language,
    setup: `${setup}\n${screen.setup ?? ""}`,
    component: screen.component,
    invoke: async (command, args) => {
      if (command === "plugin:event|listen") return 1;
      const fixed = host?.(command, args);
      if (fixed !== undefined) return fixed;
      const reply = screen.replies?.[command];
      return reply ? reply(args ?? {}) : null;
    },
  };
}

async function shownScreen(view, screen, language) {
  const pool = () => {
    const attributes = [...view.doc.querySelectorAll("*")].flatMap((node) =>
      SHOWN_ATTRIBUTES.map((name) => node.getAttribute(name) ?? ""),
    );
    return [view.doc.body.textContent ?? "", ...attributes].join("\n");
  };
  await view.find(() => pool().includes(screen.ready[language]), screen.ready[language]);
  return { view, pool };
}

export async function renderScreen(t, screen, language, options) {
  const view = await renderComponent(t, screenOptions(screen, language, options));
  return shownScreen(view, screen, language);
}

export async function bothLanguages(t, screen, options = {}) {
  const code = await bundleComponent(screenOptions(screen, "en", options));
  const shown = async (language) => {
    const view = await mountComponent(t, code, screenOptions(screen, language, options));
    return (await shownScreen(view, screen, language)).pool();
  };
  const english = await shown("en");
  for (const text of screen.expected.en) assert.ok(english.includes(text), `English: ${text}`);
  if (screen.englishOnly !== false) {
    const cleaned = (options.koreanNames ?? []).reduce(
      (text, name) => text.replaceAll(name, ""),
      english,
    );
    assert.deepEqual(
      cleaned.split("\n").filter((line) => HANGUL.test(line)),
      [],
    );
  }
  const korean = await shown("ko");
  for (const text of screen.expected.ko) assert.ok(korean.includes(text), `Korean: ${text}`);
}

export async function applyStyles(doc, ...files) {
  const sheet = doc.createElement("style");
  sheet.textContent = (await Promise.all(files.map((file) => readFile(file, "utf8")))).join("\n");
  doc.head.append(sheet);
}

export async function computedStyles(t, markup, ...files) {
  const { window } = new JSDOM(markup);
  t.after(() => window.close());
  await applyStyles(window.document, ...files);
  return (selector) => {
    const element = window.document.querySelector(selector);
    if (!element) throw Error(`Missing styled element: ${selector}`);
    return window.getComputedStyle(element);
  };
}
