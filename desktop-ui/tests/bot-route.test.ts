import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

const src = resolve(import.meta.dirname, "../src");
const bundle = await build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
      import { createRoot } from "react-dom/client";
      import { useBotRoute } from "./lib/bot-route";
      import { signals } from "./lib/signals";
      window.signals = signals;
      function Probe({ session }) {
        const route = useBotRoute(session);
        window.route = route;
        return <output>{route ? route.provider + "|" + route.label + "|" + route.pinned : "none"}</output>;
      }
      const root = createRoot(document.getElementById("root"));
      window.show = (session) => root.render(<Probe session={session} />);
    `,
  },
  plugins: [
    {
      name: "route-commands",
      setup(builder) {
        builder.onLoad({ filter: /\/lib\/workspace\.ts$/ }, () => ({
          contents: `
            export const nativeWorkspace = true, remoteWorkspace = false;
            window.asked = [];
            export async function call(name, args) {
              if (name !== "bot_route") throw Error(name);
              window.asked.push(args);
              return window.answer(args);
            }
          `,
        }));
      },
    },
  ],
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"' },
});

const chat = { id: "chat", kind: "bot-chat", provider: "claude", status: "idle" };

test("a bot composer shows the AI that will really run, keeps a choice for that chat only and returns to the table", async (t) => {
  const view = mountDesktop(bundle.outputFiles[0].text, { invoke: async () => null });
  t.after(() => view.close());
  const { doc, find } = view;
  const w = doc.defaultView;
  let runner = "gemini";
  const cells = {
    claude: { model: "opus", effort: "medium" },
    codex: { model: "gpt-6-sol", effort: "high" },
    gemini: { model: "gemini-4-neon", effort: "medium" },
  };
  w.answer = ({ provider, manual }: { provider: "claude"; manual: boolean }) => {
    const next = manual ? provider : (runner as "claude");
    return { runner: next, ...cells[next] };
  };
  const shows = (text: string) => find(() => doc.body.textContent === text, text);

  w.show({ ...chat, kind: "chat" });
  await shows("none");
  assert.equal(w.asked.length, 0);

  w.show(chat);
  await shows("gemini|지휘 · Gemini 4 Neon medium|false");
  assert.deepEqual(
    { ...w.route.send },
    { provider: "claude", manualRunner: false, model: "", effort: "" },
  );
  assert.equal(w.route.permission, "guarded");

  runner = "codex";
  w.signals.modelTiersChange.send();
  await shows("codex|지휘 · GPT-6 Sol high|false");

  w.route.choose("claude");
  await shows("claude|지휘 · Opus medium|true");
  assert.deepEqual(
    { ...w.route.send },
    { provider: "claude", manualRunner: true, model: "", effort: "" },
  );
  w.show({ ...chat, id: "other", permissionMode: "ask" });
  await shows("codex|지휘 · GPT-6 Sol high|false");
  assert.equal(w.route.permission, "ask");
  w.show(chat);
  await shows("claude|지휘 · Opus medium|true");
  w.route.reset();
  await shows("codex|지휘 · GPT-6 Sol high|false");
  w.show({ ...chat, status: "running", runModel: "claude-opus-5-5" });
  await shows("codex|지금 Opus 5.5 → 다음부터 GPT-6 Sol|false");
  w.show({ ...chat, status: "running", runModel: "gpt-6-sol" });
  await shows("codex|지휘 · GPT-6 Sol high|false");
  w.show({ ...chat, runModel: "claude-opus-5-5" });
  await shows("codex|지휘 · GPT-6 Sol high|false");
});

test("the bot composer names the AI in English when the display language is English", async (t) => {
  const view = mountDesktop(
    bundle.outputFiles[0].text,
    { invoke: async () => null },
    { language: "en" },
  );
  t.after(() => view.close());
  const { doc, find } = view;
  const w = doc.defaultView;
  const shows = (text: string) => find(() => doc.body.textContent === text, text);
  w.answer = () => ({ runner: "codex", model: "gpt-6-sol", effort: "high" });
  w.show(chat);
  await shows("codex|Lead · GPT-6 Sol high|false");
  w.show({ ...chat, status: "running", runModel: "claude-opus-5-5" });
  await shows("codex|Now Opus 5.5 → from next time GPT-6 Sol|false");
  w.answer = () => ({ runner: "codex", model: "", effort: null });
  w.show({ ...chat, id: "fresh" });
  await shows("codex|Lead · Codex default model|false");
});
