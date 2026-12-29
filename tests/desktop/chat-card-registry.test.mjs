import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { buildUi as build } from "../support/ui.mjs";
import { mountDesktop } from "./dom-fixture.mjs";

const fixture = build({
  stdin: {
    contents: `
    import { flushSync } from "react-dom";
    import { createRoot } from "react-dom/client";
    import { ChatMarkdown } from "./desktop-ui/src/components/chat-blocks/markdown";
    import { CHAT_CARDS } from "./desktop-ui/src/components/chat-blocks/cards";
    import { publishRemoteWorkspace } from "./desktop-ui/src/lib/bots";
    window.publishWorkspace = publishRemoteWorkspace;
    import { signals } from "./desktop-ui/src/lib/signals";
    window.signals = signals;
    import { PanelOpener } from "./desktop-ui/src/components/workbench";
    window.opened = [];
    const root = createRoot(document.getElementById("root"));
    window.cardLanguages = CHAT_CARDS.map((card) => card.language);
    window.renderReply = (text, assistant = true) =>
      flushSync(() =>
        root.render(
          <PanelOpener open={(id) => window.opened.push(id)}>
            <ChatMarkdown
              key={Math.random()}
              text={text}
              projectId="today"
              sessionId="session-1"
              messageId="message-1"
              canExecute
              assistant={assistant}
            />
          </PanelOpener>,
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
  "t2e-workflow": {
    valid: id("f5035e19-b4f1-4606-b5d0-4cf8d15aa8b1"),
    invalid: [id(""), "unreadable"],
  },
  "t2e-confirm": { valid: ticket, invalid: [json({ ticket: "" }), "code"] },
  "t2e-connector-draft": { valid: id("draft-1"), invalid: [json({ id: "draft-1", x: 1 }), "code"] },
  "t2e-addon-draft": {
    valid: id("draft-1"),
    invalid: [json({ id: "draft-1", name: "x" }), "code"],
  },
  "t2e-permission": {
    valid: json({ permission: "accessibility" }),
    invalid: [json({ permission: "camera" }), "unreadable"],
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

const nextKey = "t2e.next-choice:session-1:message-1";
const reply = (label) => ({ type: "reply", label, prompt: label });
const task = (label, sessionId) => ({
  type: "bot_run",
  label,
  prompt: label,
  botId: "b",
  projectId: "p",
  sessionId,
});
function nextCard(t, block, storage, respond, path) {
  return actionCard(t, "t2e-next", block, storage, respond, path);
}

async function actionCard(
  t,
  language,
  block,
  storage = {},
  respond = () => ({}),
  path = "/remote",
) {
  const ui = mountDesktop(await fixture, { invoke: async () => ({}) }, { path, storage });
  t.after(ui.close);
  const w = ui.doc.defaultView;
  const calls = [];
  w.fetch = async (url, { body }) => {
    assert.equal(url, "/api/rpc");
    const { command, args } = JSON.parse(body);
    if (command === "workspace_sync")
      return { ok: true, json: async () => ({ result: { projects: [], sessions: [] } }) };
    calls.push([command, args.input ?? args]);
    const result = respond(command, args);
    return { ok: true, json: async () => ({ result }) };
  };
  w.publishWorkspace({
    projects: [{ id: "p", name: "Example", org: "personal", path: "" }],
    sessions: [],
    bots: [
      {
        id: "b",
        name: "Writer",
        org: "personal",
        scope: { kind: "all" },
        status: "active",
        sessionIds: [],
        chatHistory: [],
        taskInfo: {},
        plans: [],
        order: 0,
      },
    ],
  });
  const render = () => w.renderReply(fence(language, json(block)));
  render();
  const get = (label) =>
    [...ui.doc.querySelectorAll(".chat-next button")].find((el) => el.textContent.trim() === label);
  return { ...ui, get, calls, w, render };
}

test("F01-20 phone toggles replies and sends once in display order, including after reload", async (t) => {
  const options = [reply("first"), reply("second"), reply("third")];
  const ui = await nextCard(t, options);
  assert.equal(ui.get("second").getAttribute("aria-pressed"), "false");
  ui.get("second").focus();
  assert.ok(ui.doc.activeElement === ui.get("second"));
  await ui.click("second");
  assert.ok(ui.get("보내기"));
  await ui.click("second");
  assert.ok(!ui.get("보내기"));
  await ui.click("third");
  await ui.click("first");
  assert.equal(ui.calls.length, 0);
  const send = ui.get("2개 보내기");
  send.click();
  send.click();
  await ui.find(() => ui.w.localStorage.getItem(nextKey), "saved choices");
  assert.deepEqual(
    ui.calls.map(([cmd, args]) => [cmd, args.prompt]),
    [["submit_followup", "1. first\n2. third"]],
  );
  const fresh = await nextCard(t, options, { [nextKey]: ui.w.localStorage.getItem(nextKey) });
  for (const name of ["first", "third"]) {
    assert.equal(fresh.get(name).getAttribute("aria-pressed"), "true");
    assert.ok(fresh.get(name).disabled);
  }
  assert.ok(fresh.get("second").disabled);
  const old = await nextCard(t, options, { [nextKey]: "0" });
  assert.equal(old.get("first").getAttribute("aria-pressed"), "true");
  assert.ok(old.get("second").disabled);
});

test("F01-20 only exclusive questions send immediately and open leaves pending choices intact", async (t) => {
  const options = [reply("yes"), reply("no")];
  const invalid = await nextCard(t, { options, exclusive: "true" });
  assert.match(invalid.doc.body.textContent, new RegExp(UNREADABLE));
  const exclusive = await nextCard(t, { options, exclusive: true });
  await exclusive.click("no");
  assert.equal(exclusive.calls[0][1].prompt, "no");
  assert.ok(exclusive.get("yes").disabled);
  const ui = await nextCard(
    t,
    [...options, { type: "open", panel: "routines", label: "open" }],
    {},
    undefined,
    "/",
  );
  let opened = 0;
  ui.w.signals.openRoutine.on(() => opened++);
  await ui.click("yes");
  await ui.click("open");
  assert.equal(opened, 1);
  assert.ok(ui.get("보내기"));
  assert.equal(ui.w.localStorage.getItem(nextKey), null);
  const phone = await nextCard(t, [
    reply("go"),
    { type: "open", panel: "memory", label: "open" },
    { type: "open", panel: "settings", label: "mac only" },
  ]);
  await phone.click("go");
  await phone.click("보내기");
  await phone.click("open");
  await phone.click("mac only");
  assert.deepEqual([...phone.w.opened], ["memory", "settings"]);
  assert.deepEqual(
    phone.calls.map(([, args]) => args.prompt),
    ["go"],
  );
});

test("F01-20 continued work waits for capacity with a stable request without holding the reply", async (t) => {
  let busy = true;
  const ui = await nextCard(
    t,
    [reply("reply"), task("one", "child"), task("two", "child")],
    {},
    (cmd) => {
      if (cmd === "bot_control" && busy) {
        busy = false;
        return { waitingForSlot: true };
      }
      return { sessionId: "child" };
    },
  );
  for (const name of ["two", "reply", "one"]) await ui.click(name);
  await ui.click("3개 보내기");
  assert.match(ui.doc.body.textContent, /대기/);
  ui.render();
  assert.ok(ui.get("one").disabled);
  await ui.find(() => ui.calls.length === 3, "slot");
  assert.deepEqual(
    ui.calls.map(([cmd, args]) => [cmd, args.prompt]),
    [
      ["bot_control", "1. one\n2. two"],
      ["submit_followup", "reply"],
      ["bot_control", "1. one\n2. two"],
    ],
  );
  assert.equal(ui.calls[0][1].sessionId, "child");
  assert.ok(ui.calls[0][1].waitForSlot);
  assert.equal(ui.calls[0][1].requestId, ui.calls[2][1].requestId);
});

test("F01-20 independent assignments stay separate and only failures can be retried after remount", async (t) => {
  let fail = true;
  const ui = await nextCard(t, [task("one"), task("two"), reply("reply")], {}, (_, args) => {
    if (args.input?.prompt === "two" && fail) {
      fail = false;
      throw Error("failed");
    }
    return { sessionId: "child" };
  });
  for (const name of ["reply", "two", "one"]) await ui.click(name);
  await ui.click("3개 보내기");
  assert.ok(ui.doc.querySelector('[role="alert"]'));
  ui.render();
  assert.ok(ui.get("one").disabled);
  assert.ok(ui.get("reply").disabled);
  assert.ok(!ui.get("two").disabled);
  await ui.click("two");
  await ui.click("보내기");
  assert.deepEqual(
    ui.calls.map(([, args]) => args.prompt),
    ["one", "two", "reply", "two"],
  );
  assert.ok(ui.get("two").disabled);
});

for (const [verdict, state, label, decision] of [
  ["fix", "decide", "남은 것도 반영해서 진행", "apply_rest"],
  ["fix", "decide", "이번엔 빼고 진행", "omit_rest"],
  ["unclear", "unclear", "점검 없이 진행", "without_review"],
  ["fix", "decide", "여기서 멈추기", "stop"],
  ["unclear", "unclear", "여기서 멈추기", "stop"],
]) {
  test(`review ${state} sends ${decision} for the design`, async (t) => {
    const card = { verdict, state, design: "d42", review: "r1" };
    const ui = await actionCard(t, "t2e-review", card);
    await ui.click(label);
    assert.equal(ui.calls[0][0], "submit_followup");
    const payload = JSON.stringify({ design: "d42", decision });
    assert.equal(ui.calls[0][1].prompt, `\`\`\`t2e-review-decision\n${payload}\n\`\`\``);
  });
}

test("a permission card opens the Accessibility settings in the Mac app and only explains on the phone", async (t) => {
  const block = fence("t2e-permission", json({ permission: "accessibility" }));
  const opens = [];
  let refuse = false;
  const mac = mountDesktop(await fixture, {
    invoke: async (command) => {
      if (command !== "open_accessibility_settings") return {};
      opens.push(command);
      if (refuse) throw Error("System Settings is disabled in isolated profiles");
      return null;
    },
  });
  t.after(mac.close);
  mac.doc.defaultView.renderReply(block);
  const says = (ui, text) => ui.doc.getElementById("root").textContent.includes(text);
  await mac.find(() => says(mac, "손쉬운 사용 권한이 필요해요"), "card title");
  assert.ok(says(mac, "시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 티투이를 켜면"));
  await mac.click("손쉬운 사용 설정 열기");
  await mac.find(() => opens.length === 1, "settings opened");
  assert.ok(!mac.doc.querySelector('[role="alert"]'));
  refuse = true;
  await mac.click("손쉬운 사용 설정 열기");
  await mac.find(() => says(mac, "손쉬운 사용 설정을 열지 못했어요."), "failure shown");

  const phone = mountDesktop(await fixture, { invoke: async () => ({}) }, { path: "/remote" });
  t.after(phone.close);
  phone.doc.defaultView.renderReply(block);
  await phone.find(() => says(phone, "손쉬운 사용 권한이 필요해요"), "card title on the phone");
  assert.ok(says(phone, "이 설정은 Mac 앱에서 열 수 있어요."));
  assert.equal(phone.doc.getElementById("root").querySelectorAll("button").length, 0);
});
