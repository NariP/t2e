import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mountDesktop } from "./dom-fixture.mjs";

const fixture = build({
  stdin: {
    contents: `
    import { flushSync } from "react-dom";
    import { createRoot } from "react-dom/client";
    import { ChatMarkdown } from "./desktop-ui/src/components/chat-blocks/markdown";
    import { CHAT_CARDS } from "./desktop-ui/src/components/chat-blocks/cards";
    const root = createRoot(document.getElementById("root"));
    window.cardLanguages = CHAT_CARDS.map((card) => card.language);
    window.renderReply = (text, assistant = true) =>
      flushSync(() =>
        root.render(
          <ChatMarkdown
            key={Math.random()}
            text={text}
            projectId="today"
            sessionId="session-1"
            messageId="message-1"
            canExecute
            assistant={assistant}
          />,
        ),
      );
  `,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  alias: { "@": resolve("desktop-ui/src") },
  bundle: true,
  write: false,
  format: "iife",
  jsx: "automatic",
  logLevel: "error",
  loader: {
    ".css": "empty",
    ".md": "text",
    ".png": "dataurl",
    ".svg": "dataurl",
    ".webp": "dataurl",
  },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env.MODE": '"test"',
    "import.meta.env.DEV": "false",
  },
}).then((result) => result.outputFiles[0].text);

const json = (value) => JSON.stringify(value);
const id = (value) => json({ id: value });
const ticket = json({ ticket: "ticket-1" });
const UNREADABLE = "블록 작성 중이거나 형식을 확인해야 해요.";
const CRASHED = "블록을 불러오지 못했어요.";
const chart = json({ type: "bar", title: "값", data: [{ label: "a", value: 1 }] });
const SAMPLES = {
  mermaid: { valid: "flowchart LR\nA-->B", invalid: null },
  chart: { valid: chart, invalid: [json({ type: "script" }), "unreadable"] },
  "t2e-chart": { valid: chart, invalid: [json({ type: "script" }), "unreadable"] },
  "t2e-routine": { valid: id("routine-1"), invalid: [id(""), "unreadable"] },
  "t2e-journal": {
    valid: json({ period: "day" }),
    invalid: [json({ period: "year" }), "unreadable"],
  },
  "t2e-bot": { valid: id("bot-1"), invalid: [json({ id: "bot-1", run: true }), "code"] },
  "t2e-ui": { valid: json({ type: "card", children: [] }), invalid: null },
  "t2e-bot-tasks": { valid: id("bot-1"), invalid: ["{}", "unreadable"] },
  "t2e-flow": { valid: id("flow-1"), invalid: ['{"id":', "code"] },
  "t2e-next": {
    valid: json([{ type: "reply", label: "Go", prompt: "go on" }]),
    invalid: ["[]", "unreadable"],
  },
  "t2e-suggestion": { valid: id("suggestion-1"), invalid: ["{}", "unreadable"] },
  "t2e-review": {
    valid: json({ verdict: "pass", design: "d", review: "r" }),
    invalid: [json({ verdict: "maybe" }), "unreadable"],
  },
  "t2e-telegram": {
    valid: json({ org: "personal" }),
    invalid: [json({ org: "nobody" }), "unreadable"],
  },
  "t2e-plan": {
    valid: json({ botId: "bot-1", planId: "plan-1" }),
    invalid: [json({ botId: "bot-1" }), "unreadable"],
  },
  "t2e-handoff": { valid: json({ botId: "bot-1" }), invalid: ["{}", "unreadable"] },
  "t2e-git": {
    valid: json({ op: "status", result: "ok", state: { branch: "main", base: "main" } }),
    invalid: [json({ op: "status" }), "unreadable"],
  },
  "t2e-pr-stack": {
    valid: json({ repo: "r", branch: "b", root: "main", prs: [] }),
    invalid: [json({ prs: "x" }), "unreadable"],
  },
  "t2e-addon": { valid: json({ id: "addon-1" }), invalid: null },
  "t2e-chrome-import": { valid: "{}", invalid: null },
  "t2e-browser-request": { valid: json({ url: "https://example.invalid" }), invalid: null },
  "t2e-storage": { valid: ticket, invalid: [json({ ticket: "ticket-1", extra: 1 }), "code"] },
  "t2e-confirm": { valid: ticket, invalid: [json({ ticket: "" }), "code"] },
  "t2e-connector-draft": { valid: id("draft-1"), invalid: [json({ id: "draft-1", x: 1 }), "code"] },
  "t2e-addon-draft": {
    valid: id("draft-1"),
    invalid: [json({ id: "draft-1", name: "x" }), "code"],
  },
};

const fence = (language, source) => `Here it is.\n\n\`\`\`${language}\n${source}\n\`\`\``;

async function mount(t) {
  const ui = mountDesktop(await fixture, { invoke: () => new Promise(() => {}) });
  t.after(ui.close);
  const w = ui.doc.defaultView;
  const show = (language, source, assistant) => {
    w.renderReply(fence(language, source), assistant);
    const root = ui.doc.getElementById("root");
    const text = root.textContent;
    if (root.querySelector(`pre > code.language-${language}`)) return "code";
    if (text.includes(UNREADABLE)) return "unreadable";
    if (text.includes(CRASHED)) return "crashed";
    return "card";
  };
  return { languages: [...w.cardLanguages], show };
}

test("F01-21 every registered chat card draws a card for a valid block and keeps its old answer for an invalid one", async (t) => {
  const { languages, show } = await mount(t);
  assert.deepEqual(
    [...languages].sort(),
    Object.keys(SAMPLES).sort(),
    "each registered card language needs a valid and invalid sample here",
  );
  assert.equal(new Set(languages).size, languages.length, "a language is registered once");
  for (const language of languages) {
    const { valid, invalid } = SAMPLES[language];
    assert.equal(show(language, valid), "card", `${language} valid block`);
    assert.equal(show(language, valid, false), "code", `${language} in a user message`);
    if (invalid) assert.equal(show(language, invalid[0]), invalid[1], `${language} invalid block`);
  }
});

test("F01-21 unregistered languages and legacy prefixes follow the registry", async (t) => {
  const { show } = await mount(t);
  assert.equal(show("js", "const a = 1;"), "code");
  assert.equal(show("t2e-unknown", "{}"), "code");
  assert.equal(show("soffy-confirm", ticket), "card");
  assert.equal(show("soffy-confirm", "{}"), "code");
});
