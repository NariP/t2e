import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { within } from "@testing-library/dom";
import { userEvent } from "@testing-library/user-event";
import { JSDOM } from "jsdom";
import { buildUi, mountDesktop } from "../desktop/dom-fixture.mjs";

export {
  buildDesktop,
  buildUi,
  mountDesktop,
  transformUi,
  waitFor,
} from "../desktop/dom-fixture.mjs";
export { botApp, helpers as botFixtures } from "../desktop/bot-helpers.mjs";
export { conversationApp, folder as projectFolder } from "../desktop/conversation-helpers.mjs";

const src = fileURLToPath(new URL("../../desktop-ui/src", import.meta.url));

export function fakeCommands(responses, fallback) {
  return async (command, args) => {
    if (Object.hasOwn(responses, command)) return responses[command](args);
    if (fallback) return fallback(command, args);
    throw Error(`Unexpected fixture command: ${command}`);
  };
}

export async function renderComponent(t, { component, invoke, setup = "", language }) {
  const bundle = await buildUi({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import { act, StrictMode } from "react";
        import { createRoot } from "react-dom/client";
        ${setup}
        window.IS_REACT_ACT_ENVIRONMENT = true;
        const root = createRoot(document.getElementById("root"));
        window.flush = act;
        window.closePanel = () => act(async () => root.unmount());
        window.ready = act(async () => root.render(<StrictMode>${component}</StrictMode>));
      `,
    },
    alias: { "@": src },
    bundle: true,
    write: false,
    jsx: "automatic",
    loader: { ".css": "empty" },
    define: {
      "process.env.NODE_ENV": '"development"',
      "import.meta.env.DEV": "false",
      "import.meta.env.MODE": '"test"',
    },
  });
  const view = mountDesktop(bundle.outputFiles[0].text, { invoke }, { language });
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
