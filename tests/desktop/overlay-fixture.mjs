import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";

const SETTINGS = {
  enabled: true,
  shortcut: "Alt+Space",
  attachFrontmostWindow: false,
  windows: [],
};
const STATE = {
  mode: "input",
  sessionId: "fixture",
  lastReply: null,
  work: null,
  status: null,
  progress: null,
  language: "ko",
};
export const WORK = { sessionId: "fixture", request: "run-1" };

let bundle;

export async function mountOverlay(state, commands = {}) {
  bundle ??= buildDesktop();
  const handlers = {
    change_events_active: () => true,
    command_bar_draft: () => undefined,
    command_bar_state: () => {
      const { settings, ...shown } = state();
      return { ...STATE, ...shown, settings: { ...SETTINGS, ...settings } };
    },
    ...commands,
  };
  const app = mountDesktop(
    await bundle,
    {
      async invoke(command, args) {
        if (!handlers[command]) throw Error(`Unexpected Tii Overlay command: ${command}`);
        return handlers[command](args);
      },
    },
    { path: "/index.html?bar=1", events: true },
  );
  const win = app.doc.defaultView;
  const says = (text) => app.doc.body.textContent.includes(text);
  const field = () =>
    app.find(() => app.doc.querySelector('textarea[aria-label="보낼 요청"]'), "request field");
  const type = async (text) => {
    const input = await field();
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value").set.call(
      input,
      text,
    );
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
  };
  return {
    ...app,
    win,
    says,
    field,
    type,
    shows: (text) => app.find(() => says(text), text),
    changed: () => app.emit("t2e:command-bar"),
    send: async (text) => {
      await type(text);
      await app.click("요청 보내기");
    },
  };
}
