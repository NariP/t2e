import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

test("Today routes daily briefing and explicit selection locally; only approval opens a populated routine", async (t) => {
  const src = resolve(import.meta.dirname, "../src");
  const result = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
import {createRoot} from "react-dom/client";
import {startConversation} from "./lib/host-chat";
import {CHAT_CARDS as cards} from "./components/chat-blocks/cards";
window.send=prompt=>startConversation(true,{provider:"claude",org:"all",sessionId:"day",prompt,clientMessageId:"msg"});
const card=cards.find(c=>c.language==="t2e-suggestion").read('{"id":"repeat-7"}');
const show=messageId=>card({sessionId:"day",messageId,canExecute:true,projectId:"today"});
window.show=()=>createRoot(document.getElementById("root")).render(<>{show("41")}{show("42")}</>);
`,
    },
    alias: { "@": src },
    bundle: true,
    write: false,
    jsx: "automatic",
    loader: {
      ".css": "empty",
      ".md": "text",
      ".woff2": "empty",
      ".svg": "dataurl",
      ".png": "dataurl",
      ".webp": "dataurl",
    },
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.DEV": "false",
      "import.meta.env.MODE": '"test"',
    },
  });
  const calls: string[] = [];
  const view = mountDesktop(result.outputFiles[0].text, {
    async invoke(
      command: string,
      args: {
        action?: { kind: string; id?: number; selector?: string };
        request?: { kind: string };
      },
    ) {
      if (command === "today_dialogue") {
        calls.push(String(args.request?.kind));
        return;
      }
      assert.equal(command, "today_control");
      const action = args.action;
      calls.push(String(action?.kind));
      if (action?.kind === "selectSuggestion") assert.equal(action.selector, "#7");
      if (action?.kind === "decideSuggestion") {
        assert.equal(action.id, 7);
        return { state: "saved", open: "routines", title: "매출 정리", prompt: "매출 정리해 줘" };
      }
      return {
        id: 7,
        message: 42,
        title: "매출 정리",
        kind: "routine",
        state: calls.includes("decideSuggestion") ? "saved" : "pending",
        summary: "일일 보고",
        runner: "claude",
      };
    },
  });
  t.after(() => view.close());
  const win = view.doc.defaultView;
  let seed: unknown;
  win.addEventListener("t2e-open-routine", (e: CustomEvent) => {
    seed = e.detail;
  });
  for (const lang of ["ko", "en"]) {
    win.document.documentElement.lang = lang;
    for (const [briefing, choice] of [
      ["daily briefing", "open suggestion #7"],
      ["오늘 브리핑", "제안 보기 #7"],
    ]) {
      await win.send(briefing);
      await win.send(choice);
      assert.deepEqual(calls, ["briefing", "selectSuggestion"]);
      calls.length = 0;
    }
  }
  win.document.documentElement.lang = "ko";
  win.show();
  await view.button("루틴 작성");
  assert.equal(seed, undefined);
  assert.equal(view.doc.querySelectorAll(".suggestion-card").length, 1);
  assert.deepEqual(calls, ["selectedSuggestion", "selectedSuggestion"]);
  await view.click("루틴 작성");
  await view.find(() => seed, "routine editor");
  await view.find(() => !view.doc.querySelector(".suggestion-card"), "approved card closes");
  assert.deepEqual(JSON.parse(JSON.stringify(seed)), {
    title: "매출 정리",
    prompt: "매출 정리해 줘",
  });
});
