import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { registeredCommands } from "../../scripts/desktop-commands.mjs";
import { mountDesktop as mountWithProfile } from "./dom-fixture.mjs";

import { argumentContracts } from "../../scripts/tauri-arguments.mjs";
const contracts = await argumentContracts();
const nativeCommands = registeredCommands(
  readFileSync(new URL("../../src-tauri/src/main.rs", import.meta.url), "utf8"),
);
function mountDesktop(code, profile, options) {
  const unexpected = new Set();
  const ui = mountWithProfile(
    code,
    {
      async invoke(command, args) {
        if (!nativeCommands.has(command)) {
          unexpected.add(command);
          throw Error(`Unregistered Tauri command: ${command}`);
        }
        const missing = (contracts.get(command) ?? []).filter(
          (k) => args?.[k] === undefined || args[k] === null,
        );
        if (missing.length) {
          const problem = `${command} missing ${missing.join(", ")}`;
          unexpected.add(problem);
          throw Error(problem);
        }
        return profile.invoke(command, args);
      },
    },
    options,
  );
  return {
    ...ui,
    close() {
      ui.close();
      assert.deepEqual([...unexpected], [], "UI attempted unregistered Tauri commands");
    },
  };
}
const bundle = build({
  stdin: {
    contents: `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { BotsPanel } from "./desktop-ui/src/components/bots-panel";
    import { ChatBot } from "./desktop-ui/src/components/chat-blocks/bot";
    import { SettingsPanel } from "./desktop-ui/src/components/settings-panel";
    import { NoticeReply } from "./desktop-ui/src/components/notice-reply";
    import { EnergyControl } from "./desktop-ui/src/components/energy-control";
    import { LocalConnector } from "./desktop-ui/src/components/local-connector";
    import { hostCommand } from "./desktop-ui/src/lib/host-commands";
    window.testHost = hostCommand;
    import { ConnectionGuide, ConnectionGuideLabel } from "./desktop-ui/src/components/connection-guide";
    function Fixture() {
      const [id,select] = React.useState("");
      if(location.hash==="#reply")return <NoticeReply notice={{id:"42",org:"studio",service:"slack",title:"검토 요청",body:"파일을 확인해 주세요.",url:"https://app.slack.com/",context:{sender:"협업자",location:"제품팀",kind:"channel",mentionedYou:true}}}/>;
      if(location.hash==="#settings")return <SettingsPanel initialTab="organizations"/>;
      if(location.hash==="#keep-awake")return <EnergyControl/>;
      if(location.hash==="#system-status")return <LocalConnector service="system-status" org="personal"/>;
      if(location.hash==="#card")return <ChatBot id="proposal-7" projectId="today" canExecute/>;
      return <><BotsPanel org="personal" botId={id} onBot={select} onCreate={()=>select("requested-from-today")}/><output>{id}</output><ConnectionGuide><span data-guide-label=""><ConnectionGuideLabel/></span></ConnectionGuide></>;
    }
    createRoot(document.getElementById("root")).render(<Fixture/>);
  `,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  alias: { "@": resolve("desktop-ui/src") },
  bundle: true,
  write: false,
  format: "iife",
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env.MODE": '"test"' },
  plugins: [
    {
      name: "unrelated-bot-details",
      setup(builder) {
        builder.onResolve({ filter: /^\.\/(bot-settings|bot-home|chat-blocks\/bot)$/ }, (args) => ({
          path: args.path,
          namespace: "unrelated",
        }));
        builder.onLoad({ filter: /.*/, namespace: "unrelated" }, () => ({
          contents: "export const BotSettings=()=>null, BotHome=()=>null, ChatBot=()=>null;",
        }));
      },
    },
  ],
}).then((result) => result.outputFiles[0].text);

function fixture(code, language, path, calls = []) {
  let state = "proposed";
  return mountDesktop(
    code,
    {
      async invoke(cmd, args) {
        calls.push([cmd, args]);
        if (cmd === "read_profile_section" && args.section === "onboarding")
          return language ? { runner: null, language, guideFinished: false, chrome: {} } : null;
        if (cmd === "today_control" && args.action.operation.kind === "creationCard") {
          const action = args.action.operation;
          assert.equal(args.organization, "personal");
          assert.equal(action.space, "today");
          assert.equal(action.proposal, 7);
          if (action.approve !== null) state = action.approve ? "active" : "dismissed";
          return {
            id: "proposal-7",
            name: "주간 리포트",
            responsibility: "매주 보고서 작성",
            scopeLabel: "Personal",
            status: state,
            skills: [],
            revision: 0,
          };
        }
        if (cmd === "workspace_query")
          return { revision: "0", rows: { projects: [], bots: [], sessions: [] } };
        if (cmd === "inbox_action")
          return args.request.kind === "calendarAgenda" ? { events: [], unavailable: [] } : [];
        return null;
      },
    },
    { path },
  );
}

test("the bots sidebar starts a Today draft without creating a bot or sending a message", async (t) => {
  const calls = [];
  const ui = fixture(await bundle, null, "/#bots", calls);
  t.after(ui.close);
  await ui.click("봇 만들기");
  await ui.find(
    () => ui.doc.querySelector("output")?.textContent === "requested-from-today",
    "Today draft navigation",
  );
  assert.equal(ui.doc.querySelector('[role="dialog"]'), null);
  assert.equal(
    calls.some(([cmd]) => ["workspace_mutate", "workspace_run", "today_control"].includes(cmd)),
    false,
  );
});

for (const [button, result] of [
  ["봇 만들기", "사용 가능"],
  ["이 제안 숨기기", "제안 숨김"],
]) {
  test(`conversation card waits for an explicit choice: ${button}`, async (t) => {
    const calls = [];
    const ui = fixture(await bundle, null, "/#card", calls);
    t.after(ui.close);
    await ui.button(button);
    assert.match(ui.doc.body.textContent, /주간 리포트.*매주 보고서 작성.*사용 범위 · Personal/);
    const decisions = () =>
      calls.filter(
        ([cmd, args]) =>
          cmd === "today_control" && typeof args.action.operation.approve === "boolean",
      );
    assert.equal(decisions().length, 0);
    await ui.click(button);
    await ui.find(() => ui.doc.body.textContent.includes(result), result);
    assert.equal(decisions().length, 1);
    assert.equal(decisions()[0][1].action.operation.approve, button === "봇 만들기");
  });
}

for (const [language, title, close] of [
  [null, "T2E connection guide", "Close"],
  ["ko", "티투이 연결 가이드", "닫기"],
]) {
  test(`first-run guide uses one language and one heading (${language ?? "default"})`, async (t) => {
    const ui = fixture(await bundle, language, "/");
    t.after(ui.close);
    await ui.button("Claude Code");
    const dialog = ui.doc.querySelector('[role="dialog"]');
    assert.deepEqual(
      [...dialog.querySelectorAll("h2")].map((el) => el.textContent),
      [title],
    );
    assert.equal(dialog.lang, language ?? "en");
    await ui.button(close);
    assert.ok(
      dialog.querySelector("input").placeholder.includes(language === "ko" ? "크롬" : "Codex"),
    );
  });
}

test("a finished guide stays open and changes language immediately and after reopening", async (t) => {
  let saved = { runner: "codex", language: "en", guideFinished: true, chrome: {} };
  const ui = mountDesktop(
    await bundle,
    {
      async invoke(command, args) {
        if (command === "read_profile_section" && args.section === "onboarding") return saved;
        if (command === "write_profile_section" && args.section === "onboarding")
          saved = args.value;
        return null;
      },
    },
    { path: "/#bots" },
  );
  t.after(ui.close);
  const w = ui.doc.defaultView;
  await ui.button("봇 만들기");
  const open = () => w.dispatchEvent(new w.Event("t2e:open-guide"));
  open();
  await ui.button("Close");
  await ui.field("Message", "language");
  await ui.click("Send");
  await ui.click("한국어");
  await ui.button("닫기");
  assert.equal(saved.language, "ko");
  assert.match(
    ui.doc.querySelector('[role="dialog"]').textContent,
    /티투이 연결 가이드.*메시지.*보내기/,
  );
  await ui.click("닫기");
  open();
  await ui.button("닫기");
  assert.equal(ui.doc.querySelector("[data-guide-label]").textContent, "티투이 연결 가이드");
  assert.equal(ui.doc.querySelector('[role="dialog"]').lang, "ko");
});

test("browser controls use the installed host contract and the selected organization", async (t) => {
  const calls = [];
  const ui = fixture(await bundle, null, "/#bots", calls);
  t.after(ui.close);
  const host = ui.doc.defaultView.testHost;
  const org = "personal";
  const tab = "fe118509-c920-4a62-816e-ff683cf8b339";
  const url = "https://example.test/";
  const bounds = { x: 0, y: 8, width: 320, height: 240 };
  const invoke = async (action, args) => {
    await host("browser_action", { action, org, tab, ...args });
    return JSON.parse(JSON.stringify(calls.at(-1)));
  };
  assert.deepEqual(await invoke("hide"), ["browser_control", { request: { kind: "hide" } }]);
  assert.deepEqual(await invoke("show", { url, bounds, hidden: true }), [
    "browser_control",
    { request: { kind: "show", org, tab, url, bounds, hidden: true } },
  ]);
  for (const kind of ["navigate", "reload", "back", "forward", "close"]) {
    const extra = kind === "navigate" ? { url } : {};
    assert.deepEqual(await invoke(kind, extra), [
      "browser_control",
      { request: { kind, org, tab, ...extra } },
    ]);
  }
  assert.deepEqual(await invoke("external", { url }), [
    "chrome_open_url",
    { organizationId: org, url },
  ]);
  assert.equal((await host("browser_login_spaces", { org })).selected, org);
});

test("an open guide reloads the language saved in a second settings tab", async (t) => {
  let language = "en";
  const ui = mountDesktop(
    await bundle,
    {
      async invoke(command, args) {
        if (command === "read_profile_section" && args.section === "onboarding")
          return { runner: "codex", language, guideFinished: true, chrome: {} };
        return null;
      },
    },
    { path: "/#bots" },
  );
  t.after(ui.close);
  const w = ui.doc.defaultView;
  await ui.button("봇 만들기");
  w.dispatchEvent(new w.Event("t2e:open-guide"));
  await ui.button("Close");
  language = "ko";
  w.dispatchEvent(new w.StorageEvent("storage", { key: "t2e.profile.onboarding" }));
  await ui.button("닫기");
  await ui.find(
    () => ui.doc.querySelector('[role="dialog"] input')?.placeholder.includes("크롬"),
    "Korean guide content",
  );
});

test("organizations are created in Settings without AI and never by the connection guide", async (t) => {
  const values = new Map();
  const calls = [];
  const profile = {
    async invoke(command, args) {
      calls.push(command);
      if (command === "read_profile_section") return values.get(args.section) ?? null;
      if (command === "write_profile_section") values.set(args.section, args.value);
      if (command === "pet_status") return { enabled: false, waiting: [], working: 0 };
      return null;
    },
  };
  const guideUi = mountDesktop(await bundle, profile);
  t.after(guideUi.close);
  await guideUi.field("Message", "create organization Studio");
  await guideUi.click("Send");
  await guideUi.find(
    () => guideUi.doc.body.textContent.includes("Ask to connect"),
    "connection guidance",
  );
  assert.equal(values.has("organizations"), false);
  const ui = mountDesktop(await bundle, profile, { path: "/#settings" });
  t.after(ui.close);
  await ui.click("새 조직");
  await ui.field("조직 이름", "Studio");
  await ui.click("조직 만들기");
  await ui.find(
    () => values.get("organizations")?.organizations.some((row) => row.name === "Studio"),
    "saved organization",
  );
  assert.equal(calls.includes("onboarding_connect"), false);
  assert.equal(calls.includes("workspace_run"), false);
});

test("renderer passes the reviewed archive ticket and the exact queue edit precondition to native", async (t) => {
  const calls = [];
  const ui = mountDesktop(
    await bundle,
    {
      async invoke(command, args) {
        calls.push([command, args]);
        if (command === "archived_preview") return { ticket: "review-1" };
        if (command === "archived_clean" || command === "workspace_mutate") return null;
        throw Error(`Unexpected native command: ${command}`);
      },
    },
    { path: "/#card" },
  );
  t.after(ui.close);
  const host = ui.doc.defaultView.testHost;
  await host("delete_archived_sessions", { sessionIds: ["archived-a"] });
  await host("edit_followup", {
    sessionId: "chat-b",
    messageId: "12",
    expected: "before",
    prompt: "after",
  });
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        calls.filter(([cmd]) =>
          ["archived_preview", "archived_clean", "workspace_mutate"].includes(cmd),
        ),
      ),
    ),
    [
      ["archived_preview", { selected: ["archived-a"] }],
      ["archived_clean", { ticket: "review-1" }],
      [
        "workspace_mutate",
        {
          request: {
            kind: "queueControl",
            thread: "chat-b",
            id: 12,
            op: "edit",
            text: "after",
            expected: "before",
          },
        },
      ],
    ],
  );
});

test("an unknown native command fails even when the calling UI catches the exception", async () => {
  const ui = mountDesktop(
    "window.__TAURI_INTERNALS__.invoke('missing_example').catch(()=>{})",
    { invoke: async () => null },
    {},
  );
  assert.throws(ui.close, /unregistered Tauri commands/i);
});

test("a caught call missing a required Tauri argument still fails the fixture", async () => {
  const ui = mountDesktop(
    "window.__TAURI_INTERNALS__.invoke('inbox_sync',{org:'other'}).catch(()=>{})",
    { invoke: async () => null },
    {},
  );
  assert.throws(ui.close, /inbox_sync missing organization, id/);
});

test("reply button reviews the exact organization and edited text before sending the issued ticket", async (t) => {
  const sent = [];
  const ui = mountDesktop(
    await bundle,
    {
      invoke: async (command, payload) => {
        sent.push(JSON.parse(JSON.stringify([command, payload])));
        if (command === "inbox_action")
          return {
            ticket: "reviewed",
            source: "Studio Slack",
            target: "thread-1",
            body: payload.request.text,
          };
        if (command === "inbox_reply") return null;
        throw Error(`Unexpected command ${command}`);
      },
    },
    { path: "/#reply" },
  );
  t.after(ui.close);
  await ui.click("답장하기");
  await ui.field("답장 내용", "확인했어요");
  await ui.click("답장 검토");
  assert.deepEqual(sent, [
    [
      "inbox_action",
      { request: { kind: "draftReply", organization: "studio", id: 42, text: "확인했어요" } },
    ],
  ]);
  await ui.click("확인 후 전송");
  assert.deepEqual(sent[1], ["inbox_reply", { organization: "studio", ticket: "reviewed" }]);
});

test("keep-awake controls use the built-in sleep prevention, not another app", async (t) => {
  const sent = [];
  let manual = "off";
  const ui = mountDesktop(
    await bundle,
    {
      invoke: async (command, payload) => {
        sent.push(JSON.parse(JSON.stringify([command, payload ?? null])));
        const view = () => ({ settings: {}, manual, active: manual, localJobs: 0, error: null });
        if (command === "sleep_settings") return view();
        if (command === "sleep_manual") {
          manual = payload.mode;
          return view();
        }
        throw Error(`Unexpected command ${command}`);
      },
    },
    { path: "/#keep-awake" },
  );
  t.after(ui.close);
  await ui.find(() => ui.doc.body.textContent.includes("잠자기 방지 꺼짐"), "initial state");
  await ui.click("Mac만 1시간");
  await ui.find(() => ui.doc.body.textContent.includes("Mac만 깨워두는 중"), "mac awake");
  assert.deepEqual(
    sent.find(([c]) => c === "sleep_manual"),
    ["sleep_manual", { mode: "mac", hour: true }],
  );
});

test("system status reads the built-in host status", async (t) => {
  const sent = [];
  const ui = mountDesktop(
    await bundle,
    {
      invoke: async (command) => {
        sent.push(command);
        if (command === "system_status")
          return {
            memoryBytes: 16 * 1024 ** 3,
            memoryUsed: 8 * 1024 ** 3,
            diskAvailable: 100 * 1024 ** 3,
            diskTotal: 500 * 1024 ** 3,
            batteryPercent: 80,
          };
        throw Error(`Unexpected command ${command}`);
      },
    },
    { path: "/#system-status" },
  );
  t.after(ui.close);
  await ui.click("상태 확인");
  await ui.find(() => ui.doc.body.textContent.includes("100.0 / 500.0 GB"), "disk");
  assert.match(ui.doc.body.textContent, /메모리 8\.0 \/ 16\.0 GB/);
  assert.deepEqual(sent, ["system_status"]);
});
