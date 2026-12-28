import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { registeredCommands } from "../../scripts/desktop-commands.mjs";
import { buildUi as build } from "../support/ui.mjs";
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
    import { SettingsPanel } from "./desktop-ui/src/components/settings-panel";
    import { hostCommand } from "./desktop-ui/src/lib/host-commands";
    window.testHost = hostCommand;
    import { ConnectionGuide, ConnectionGuideLabel } from "./desktop-ui/src/components/connection-guide";
    function Fixture() {
      const [id,select] = React.useState("");
      if(location.hash==="#settings")return <SettingsPanel initialTab="organizations"/>;
      if(location.hash==="#host")return null;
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
  return mountDesktop(
    code,
    {
      async invoke(cmd, args) {
        calls.push([cmd, args]);
        if (cmd === "read_profile_section" && args.section === "onboarding")
          return language ? { runner: null, language, guideFinished: false, chrome: {} } : null;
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
  assert.ok(!ui.doc.querySelector('[role="dialog"]'));
  assert.equal(
    calls.some(([cmd]) => ["workspace_mutate", "workspace_run", "today_control"].includes(cmd)),
    false,
  );
});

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
  await ui.button("Create bot");
  const open = () => w.dispatchEvent(new w.Event("t2e:open-guide"));
  open();
  await ui.button("Close");
  await ui.click("한국어");
  await ui.button("닫기");
  assert.equal(saved.language, "ko");
  assert.match(
    ui.doc.querySelector('[role="dialog"]').textContent,
    /티투이 연결 가이드.*가이드를 마쳤어요/,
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

test("a profile pack translates an open desktop and can be removed without restarting", async (t) => {
  const state = { runner: "codex", language: "en", guideFinished: true, chrome: {} };
  const ui = mountDesktop(
    await bundle,
    {
      async invoke(command, args) {
        if (command === "read_profile_section" && args.section === "onboarding") return state;
        if (command === "read_language_pack")
          return { code: "ja", name: "日本語", entries: { "Create bot": "作成", Close: "閉じる" } };
        return null;
      },
    },
    { path: "/#bots" },
  );
  t.after(ui.close);
  const win = ui.doc.defaultView;
  const sync = () =>
    win.dispatchEvent(new win.StorageEvent("storage", { key: "t2e.profile.onboarding" }));
  await ui.button("Create bot");
  state.languagePack = "ja";
  sync();
  await ui.button("作成");
  win.dispatchEvent(new win.Event("t2e:open-guide"));
  await ui.button("閉じる");
  state.languagePack = null;
  sync();
  await ui.button("Close");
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
  await ui.button("Create bot");
  w.dispatchEvent(new w.Event("t2e:open-guide"));
  await ui.button("Close");
  language = "ko";
  w.dispatchEvent(new w.StorageEvent("storage", { key: "t2e.profile.onboarding" }));
  await ui.button("닫기");
  await ui.find(
    () =>
      ui.doc.querySelector('[role="dialog"]')?.lang === "ko" &&
      ui.doc.querySelector('[role="dialog"]')?.textContent.includes("가이드를 마쳤어요"),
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
  await guideUi.find(
    () => guideUi.doc.body.textContent.includes("Which AI subscription"),
    "connection guidance",
  );
  assert.equal(guideUi.doc.body.textContent.includes("새 조직"), false);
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
        if (command === "archived_preview") {
          return { ticket: "review-1", warnings: ["local files"] };
        }
        if (command === "archived_clean" || command === "workspace_mutate") return null;
        throw Error(`Unexpected native command: ${command}`);
      },
    },
    { path: "/#host" },
  );
  t.after(ui.close);
  const host = ui.doc.defaultView.testHost;
  const preview = await host("preview_archived_sessions", { sessionIds: ["archived-a"] });
  assert.deepEqual(Array.from(preview.warnings), ["local files"]);
  assert.equal(
    calls.some(([command]) => command === "archived_clean"),
    false,
  );
  await host("delete_archived_sessions", { sessionIds: ["archived-a"], ticket: preview.ticket });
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
