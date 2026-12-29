import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  botChatActions,
  browserEnvironmentError,
  dedicatedDescriptions,
  description,
  dynamicTool,
  fixedRules,
  helpReader,
  isAction,
  needsAppToolApproval,
  offer,
  onlyOffered,
  toolHelp,
} from "../../integrations/agent-bridge/app-tools.ts";

const declared = JSON.parse(
  readFileSync(new URL("../../src-tauri/declarations/core-tools.json", import.meta.url), "utf8"),
);
const offerAsApp = (names) => offer(names, declared);

test("the model is shown only the actions the app offers for this run", () => {
  offerAsApp(["sessions", "memory_save", "background_run"]);
  const text = description();
  for (const dead of ["playwright_browser", "session_inquiry", "terminal", "desktop"])
    assert.doesNotMatch(text, new RegExp(`\\b${dead}\\b`));
  const offered = dynamicTool().inputSchema.properties.action.enum;
  assert.ok(offered.includes("sessions") && offered.includes("help") && offered.includes("wait"));
  assert.ok(!offered.includes("terminal"));
  assert.equal(isAction("terminal"), false);
  assert.equal(isAction("sessions"), true);
  assert.ok(!toolHelp().actions.includes("terminal"));
  assert.equal(toolHelp("terminal").instructions, undefined);
  const help = toolHelp("background_run").instructions;
  assert.match(help, /background_run/);
  assert.doesNotMatch(help, /background_stop|dev_servers/);
  assert.deepEqual(Object.keys(dedicatedDescriptions()), []);
});

test("dedicated tools and their instructions appear only when offered", () => {
  offer(["sessions", "desktop"]);
  assert.deepEqual(Object.keys(dedicatedDescriptions()), ["desktop"]);
  assert.equal(
    onlyOffered("Use playwright_browser to open tabs. Read files freely."),
    "Read files freely.",
  );
  offer(undefined);
  assert.equal(isAction("terminal"), false);
  assert.ok(isAction("help") && isAction("wait"));
});

test("the bridge offers exactly the start message's actions and takes help and approval from its declarations", () => {
  const start = [
    ...declared.map((tool) => tool.name),
    "help",
    "wait",
    "task_result",
    "ui_catalog",
    "approval_plan",
  ];
  offer(start, declared);
  assert.deepEqual(dynamicTool().inputSchema.properties.action.enum, start);
  assert.deepEqual(toolHelp().actions, start);
  for (const tool of declared)
    assert.equal(toolHelp(tool.name).instructions, onlyOffered(tool.description), tool.name);
});

test("a tool added to the declarations is offered, described and gated without editing the bridge", () => {
  const added = {
    name: "brand_new_tool",
    description: "brand_new_tool:{id} changes a fixture record for this contract test.",
    mutating: true,
  };
  offer([...declared.map((tool) => tool.name), added.name, "help"], [...declared, added]);
  assert.ok(isAction(added.name));
  assert.ok(dynamicTool().inputSchema.properties.action.enum.includes(added.name));
  assert.equal(toolHelp(added.name).instructions, added.description);
  assert.equal(needsAppToolApproval(added.name, {}), true);
});

test("background tools describe what the app runs: a package.json script by name, stopped after two hours", () => {
  offerAsApp(["background_run", "background_tasks", "background_stop"]);
  const run = toolHelp("background_run").instructions;
  assert.match(run, /package\.json script/);
  assert.match(run, /two hours/);
  assert.doesNotMatch(run, /shell command|timeoutMinutes/);
  const tasks = toolHelp("background_tasks").instructions;
  assert.match(tasks, /scripts/);
  assert.doesNotMatch(tasks, /generate enqueues/);
});

test("the storage tool reports and previews but leaves the cleanup to the user's card", () => {
  offerAsApp(["storage"]);
  const help = toolHelp("storage").instructions;
  assert.match(help, /report/);
  assert.match(help, /preview/);
  assert.match(help, /card/);
  assert.ok(dynamicTool().inputSchema.properties.action.enum.includes("storage"));
});

test("help and approval for app-handled tools come from the declarations the app sends", () => {
  offer(
    ["memory_save", "sessions", "send_session"],
    [
      {
        name: "memory_save",
        description: "memory_save:{title} declared by the app",
        mutating: true,
      },
      { name: "sessions", description: "sessions:{} declared listing", mutating: false },
      {
        name: "send_session",
        description: "send_session:{targetId,instruction} declared hand-off",
        mutating: true,
      },
    ],
  );
  assert.equal(toolHelp("memory_save").instructions, "memory_save:{title} declared by the app");
  assert.equal(
    toolHelp("send_session").instructions,
    "send_session:{targetId,instruction} declared hand-off",
  );
  assert.equal(needsAppToolApproval("memory_save", {}), true);
  assert.equal(needsAppToolApproval("sessions", {}), false);
  offer(
    ["memory_save"],
    [{ name: "memory_save", description: "memory_save:{} read only now", mutating: false }],
  );
  assert.equal(needsAppToolApproval("memory_save", {}), false);
});

test("status reads are offered as read-only tools with the app's own help", () => {
  const reads = ["deployments", "usage", "system_status", "notices"];
  offerAsApp(reads);
  const offered = dynamicTool().inputSchema.properties.action.enum;
  for (const name of reads) {
    assert.ok(offered.includes(name), name);
    assert.equal(needsAppToolApproval(name, { refresh: true }), false, name);
  }
  const deployments = toolHelp("deployments").instructions;
  assert.match(deployments, /Only refresh:true with accountId/);
  assert.doesNotMatch(deployments, /deploymentLinks|inline dashboard card/);
  assert.match(toolHelp("usage").instructions, /tokens.*balances.*limits/);
  assert.match(toolHelp("notices").instructions, /does not mark, archive or reply/);
});

test("terminal reads need no approval while opening, typing and closing do", () => {
  offerAsApp(["terminal", "open_panel"]);
  for (const action of ["list", "keys", "read", "show"])
    assert.equal(needsAppToolApproval("terminal", { action }), false, action);
  for (const action of ["open", "write", "close"])
    assert.equal(needsAppToolApproval("terminal", { action }), true, action);
  assert.equal(needsAppToolApproval("open_panel", { panel: "vault-add" }), false);
  assert.match(toolHelp("terminal").instructions, /envSecrets/);
  assert.match(toolHelp("terminal").instructions, /REDACTED/);
});

test("the key-entry form is one open_panel call, not a second tool", () => {
  offerAsApp(undefined);
  assert.equal(isAction("request_secret"), false);
  const openPanel = toolHelp("open_panel").instructions;
  assert.match(openPanel, /vault-add/);
  assert.match(openPanel, /vault-import/);
  assert.match(openPanel, /vault-transfer/);
  assert.match(openPanel, /figma-login/);
  assert.match(openPanel, /\.env.*CSV|CSV.*\.env/);
  assert.match(openPanel, /another T2E profile|profile transfer|transfer/i);
  assert.match(description(), /vault-add[^.\n]*(import|transfer)/i);
  assert.doesNotMatch(description(), /request_secret/);
});

test("session_inquiry uses the app declaration and needs no approval", () => {
  offerAsApp(["session_inquiry"]);
  assert.ok(dynamicTool().inputSchema.properties.action.enum.includes("session_inquiry"));
  assert.equal(needsAppToolApproval("session_inquiry", { operation: "ask" }), false);
  assert.match(toolHelp("session_inquiry").instructions, /find.*ask.*notify.*status.*cancel/);
});

test("bot_run help comes from the app declaration without stale steered claims and bot_handoff stays separate", () => {
  offerAsApp(["bot_run", "bot_handoff"]);
  const run = toolHelp("bot_run").instructions;
  assert.match(run, /requestId:UUID/);
  assert.doesNotMatch(run, /steered/);
  const handoff = toolHelp("bot_handoff").instructions;
  assert.match(handoff, /bot_handoff/);
  assert.doesNotMatch(handoff, /bot_run:|steered/);
});

test("every offered tool keeps the line that explains its own arguments", () => {
  const inBotChat = declared.filter((tool) => tool.botChat);
  for (const offered of [declared, inBotChat]) {
    offerAsApp(offered.map((tool) => tool.name));
    for (const { name, description } of offered) {
      if (!description.startsWith(`${name}:`)) continue;
      const usage = description.split(/(?<=[.!?])\s+/)[0];
      assert.ok(toolHelp(name).instructions.startsWith(usage), name);
    }
  }
});

test("settings skips duplicate bridge approval for read queries and backend-approved changes", () => {
  offerAsApp(["settings"]);
  assert.equal(needsAppToolApproval("settings", {}), false);
  for (const key of ["git.authors", "git.default"]) {
    assert.equal(needsAppToolApproval("settings", { changes: [{ key, value: "id" }] }), false);
  }
  assert.equal(
    needsAppToolApproval("settings", { changes: [{ key: "ui.theme", value: "dark" }] }),
    true,
  );
  assert.equal(
    needsAppToolApproval("settings", {
      changes: [{ key: "account.a1.organizations", value: "personal,work" }],
    }),
    false,
  );
  assert.equal(
    needsAppToolApproval("settings", { changes: [{ key: "remote.enabled", value: "on" }] }),
    false,
  );
});

test("notification tools come from the app: reads run directly, rule and source changes ask, replies use the app's own approval", () => {
  offerAsApp(["notice_rules", "notification_sources", "inbox_reply", "telegram_read", "notices"]);
  for (const input of [{}, { action: "list" }]) {
    assert.equal(needsAppToolApproval("notice_rules", input), false);
    assert.equal(needsAppToolApproval("notification_sources", input), false);
  }
  for (const action of ["add", "remove"])
    assert.equal(needsAppToolApproval("notice_rules", { action }), true, action);
  assert.equal(needsAppToolApproval("notification_sources", { action: "candidates" }), false);
  const sourceTool = declared.find((tool) => tool.name === "notification_sources");
  assert.deepEqual(sourceTool.batch.actions, ["", "list", "candidates"]);
  for (const action of ["register", "remove", "pause", "resume", "sync", "collector"])
    assert.equal(needsAppToolApproval("notification_sources", { action }), true, action);
  assert.equal(needsAppToolApproval("inbox_reply", { noticeId: 1, text: "hi" }), false);
  assert.equal(needsAppToolApproval("telegram_read", {}), false);
  const rules = toolHelp("notice_rules").instructions;
  assert.match(rules, /field\?:subject\|body\|sender\|place/);
  assert.doesNotMatch(rules, /notification_sources:|note\?/);
  assert.match(toolHelp("notification_sources").instructions, /lastChecked/);
  assert.match(toolHelp("inbox_reply").instructions, /only once/);
  const telegram = toolHelp("telegram_read").instructions;
  assert.match(telegram, /cannot send/);
  assert.doesNotMatch(telegram, /accountId/);
  offer(undefined);
  assert.equal(isAction("telegram_send"), false);
  assert.doesNotMatch(description(), /telegram_send/);
});

test("overlay_settings lists directly and asks before every change", () => {
  offerAsApp(["overlay_settings"]);
  for (const input of [{}, { action: "list" }])
    assert.equal(needsAppToolApproval("overlay_settings", input), false);
  for (const input of [
    { action: "set", remember: false },
    { action: "forget_window", all: true },
    { action: "forget_request", request: "open notes" },
  ])
    assert.equal(needsAppToolApproval("overlay_settings", input), true, input.action);
  const help = toolHelp("overlay_settings").instructions;
  assert.match(help, /^overlay_settings:\{action\?:list\|set\|forget_window\|forget_request/u);
  assert.match(help, /read-only conversations only list/u);
  const tool = declared.find(({ name }) => name === "overlay_settings");
  assert.deepEqual(tool.batch.actions, ["", "list"]);
});

test("memory_delete and routine_manage are offered as mutating tools from core declarations", () => {
  offerAsApp(["memory_delete", "routine_manage"]);
  const offered = dynamicTool().inputSchema.properties.action.enum;
  for (const name of ["memory_delete", "routine_manage"]) {
    assert.ok(offered.includes(name), name);
    assert.equal(needsAppToolApproval(name, {}), true, name);
    assert.match(toolHelp(name).instructions, new RegExp(`^${name}:`));
  }
});

test("browser, chrome_profile, and mobile allow read actions without approval and gate mutations", () => {
  offerAsApp(["browser", "chrome_profile", "mobile"]);
  const offered = dynamicTool().inputSchema.properties.action.enum;
  for (const name of ["browser", "chrome_profile", "mobile"]) {
    assert.ok(offered.includes(name), name);
    assert.match(toolHelp(name).instructions, new RegExp(`^${name}:`));
  }
  for (const action of [
    "",
    "list",
    "snapshot",
    "inspect",
    "login_accounts",
    "open",
    "navigate",
    "scroll",
    "close",
  ])
    assert.equal(needsAppToolApproval("browser", { action }), false, action);
  assert.doesNotMatch(toolHelp("browser").instructions, /\breceipts\b/);
  for (const action of ["button", "autofill", "login_fill"])
    assert.equal(needsAppToolApproval("browser", { action }), true, action);

  for (const action of ["", "status", "receipts", "open"])
    assert.equal(needsAppToolApproval("chrome_profile", { action }), false, action);
  assert.equal(needsAppToolApproval("chrome_profile", { action: "revoke" }), true);

  assert.equal(needsAppToolApproval("mobile", {}), false);
  assert.equal(needsAppToolApproval("mobile", { operation: "status" }), false);
  assert.equal(needsAppToolApproval("mobile", { operation: "list" }), false);
  assert.equal(needsAppToolApproval("mobile", { operation: "request", action: "frame" }), false);
  for (const action of ["tap", "swipe", "text", "home", "back"])
    assert.equal(needsAppToolApproval("mobile", { operation: "request", action }), true, action);
});

test("remaining management and convenience tools declare proper help and approval behavior", () => {
  const names = [
    "preview_share",
    "project_outputs",
    "mutual_review",
    "polish_text",
    "app_update",
    "desktop_pet",
    "start_project",
    "external_sessions",
    "inbox_mark",
    "inbox_todo",
  ];
  offerAsApp(names);
  const offered = dynamicTool().inputSchema.properties.action.enum;
  for (const name of names) {
    assert.ok(offered.includes(name), name);
    assert.match(toolHelp(name).instructions, new RegExp(`^${name}:`));
  }
  assert.equal(needsAppToolApproval("polish_text", { text: "hi" }), true);
  assert.equal(needsAppToolApproval("desktop_pet", {}), false);
  assert.equal(needsAppToolApproval("desktop_pet", { enabled: true }), true);
  assert.equal(needsAppToolApproval("preview_share", { action: "list" }), false);
  assert.equal(needsAppToolApproval("preview_share", { action: "create" }), true);
  assert.equal(needsAppToolApproval("preview_share", { action: "share" }), false);
  assert.equal(needsAppToolApproval("project_outputs", { action: "list" }), false);
  assert.equal(needsAppToolApproval("project_outputs", { action: "trash" }), false);
  assert.equal(needsAppToolApproval("mutual_review", { action: "changes" }), false);
  assert.equal(needsAppToolApproval("mutual_review", { action: "start" }), false);
  assert.equal(needsAppToolApproval("app_update", { action: "status" }), false);
  assert.equal(needsAppToolApproval("app_update", { action: "install" }), false);
  assert.equal(needsAppToolApproval("start_project", { action: "start" }), true);
  assert.equal(needsAppToolApproval("start_project", { action: "connect" }), false);
  assert.equal(needsAppToolApproval("external_sessions", { action: "search" }), false);
  assert.equal(needsAppToolApproval("external_sessions", { action: "sync" }), true);
  assert.equal(needsAppToolApproval("inbox_mark", { action: "read" }), true);
  assert.equal(needsAppToolApproval("inbox_todo", { noticeId: 1 }), true);
});

test("tool approval readOnlyActions, botChat membership, and profile settings flow from declarations", () => {
  const custom = {
    name: "custom_declarative",
    description: "custom_declarative:{action} declared dynamically",
    mutating: true,
    readOnlyActions: ["list"],
    botChat: true,
  };
  offer([...declared.map((t) => t.name), custom.name, "help"], [...declared, custom]);
  assert.equal(needsAppToolApproval(custom.name, { action: "list" }), false);
  assert.equal(needsAppToolApproval(custom.name, { action: "delete" }), true);
  assert.equal(botChatActions.has(custom.name), true);
  assert.equal(botChatActions.has("sessions"), true);
  assert.equal(botChatActions.has("connectors"), true);
  assert.equal(botChatActions.has("settings"), false);
  assert.equal(
    needsAppToolApproval("settings", { changes: [{ key: "profile.claude", value: "work" }] }),
    false,
  );
});

test("bot chat can offer a GitHub connection card after a commit or push needs an account", () => {
  offer(["github_connection"], declared, true);
  assert.ok(isAction("github_connection"));
  assert.equal(needsAppToolApproval("github_connection", { action: "status" }), false);
  for (const action of ["connect", "bind", "unbind", "disconnect"])
    assert.equal(needsAppToolApproval("github_connection", { action }), true);
  assert.match(fixedRules({ botChat: true }), /commit\/push use github_connection/);
  assert.match(toolHelp("github_connection").instructions, /connected\/account/);
});

test("bot chats can inspect browsers and open http(s) links without prompting while still gating writes", () => {
  offer(["browser", "chrome_profile", "terminal"], declared, true);
  for (const [name, read] of [
    ["browser", "snapshot"],
    ["chrome_profile", "status"],
  ]) {
    assert.equal(botChatActions.has(name), true, name);
    assert.ok(isAction(name), name);
    assert.equal(toolHelp(name).guide, "web");
    assert.equal(needsAppToolApproval(name, { action: read }), false);
    assert.equal(needsAppToolApproval(name, { action: "open", url: "https://example.com" }), false);
  }
  assert.equal(needsAppToolApproval("browser", { action: "login_fill" }), true);
  assert.equal(needsAppToolApproval("chrome_profile", { action: "revoke" }), true);
  assert.equal(isAction("terminal"), false);
  assert.match(fixedRules({ botChat: true }), /never with shell open/i);
});

test("a bot chat is told to hand connected Chrome page work to a task", () => {
  offer(["browser", "chrome_profile", "bot_run"], declared, true);
  const rules = fixedRules({ botChat: true });
  assert.match(rules, /connected Chrome[^\n]*bot_run/u);
  assert.match(rules, /never answer that it cannot be done/iu);
  offer(["browser", "chrome_profile", "browser_control", "bot_run"], declared, false);
  assert.doesNotMatch(fixedRules({ botTask: true }), /never answer that it cannot be done/iu);
});

test("web guidance names the isolated browser and paired Chrome tools only", () => {
  offerAsApp(["browser", "chrome_profile", "desktop", "open_links"]);
  const web = toolHelp("web").instructions;
  for (const text of [
    web,
    description(),
    toolHelp("computer").instructions,
    browserEnvironmentError("chrome"),
  ]) {
    assert.match(text, /\bbrowser\b/u);
    assert.match(text, /\bchrome_profile\b/u);
    assert.doesNotMatch(text, /playwright_browser|agent_browser/u);
  }
  for (const instructions of [web, toolHelp("browser").instructions]) {
    assert.match(instructions, /connected Chrome/u);
    assert.doesNotMatch(instructions, /publication[^.]*side panel/u);
  }
  assert.match(web, /WebView/u);
  assert.match(web, /receipts/u);
  assert.match(web, /grouped/u);
  assert.doesNotMatch(toolHelp("open_links").instructions, /playwright_browser|agent_browser/u);
  offer(undefined, declared);
  assert.ok(!isAction("playwright_browser") && !isAction("agent_browser"));
});

test("help is given once per run and the quick forms follow the offered actions", () => {
  offerAsApp(["sessions", "bots"]);
  const help = helpReader();
  const first = help("sessions");
  assert.match(first.instructions, /sessions:/);
  const second = help("sessions");
  assert.ok(second.instructions.length < 200);
  assert.equal(help("sessions", true).instructions, first.instructions);
  assert.equal(helpReader()("sessions").instructions, first.instructions);
  assert.ok(help().actions.includes("sessions"));
  assert.match(description(), /sessions \{"query"/);
  assert.doesNotMatch(description(), /bot_remember|memory_list \{/);
});

test("quick calls and one-line hints expose message_search, code_map, and symbol_impact only when offered", () => {
  offerAsApp([
    "sessions",
    "message_search",
    "code_map",
    "symbol_impact",
    "briefing",
    "memory_list",
    "journal_list",
  ]);
  const withTools = description();
  assert.match(withTools, /message_search \{"query"/);
  assert.match(withTools, /code_map \{\}/);
  assert.match(withTools, /symbol_impact \{"symbol"/);
  assert.match(withTools, /past chat text/);
  assert.match(withTools, /callers and related tests/);

  offerAsApp(["sessions", "briefing", "memory_list", "journal_list"]);
  const withoutTools = description();
  assert.doesNotMatch(withoutTools, /message_search|code_map|symbol_impact/);
  assert.match(withoutTools, /memory_list finds memory/);
});

test("every run is told to start independent subtasks together and a bot chat how to wait once", () => {
  offer(["bots", "bot_run", "wait_for"], declared, true);
  const bot = fixedRules({ botChat: true });
  assert.match(bot, /Start independent subtasks together \(subagents or tasks\), then wait once/);
  assert.match(
    bot,
    /bot_run once per independent task, then one wait_for with targets of every sessionId \(policy allSettled\)/,
  );
  offerAsApp(["sessions", "wait_for", "bot_run"]);
  const project = fixedRules({ botChat: false });
  assert.match(project, /Start independent subtasks together/);
  assert.doesNotMatch(project, /bot_run once per/);
  assert.match(toolHelp("waiting").instructions, /ONE wait_for with targets/);
});

test("a bot chat gets bot_log for its work history and bot_remember sends work history there", () => {
  offer(["bots", "bot_remember", "bot_log", "sessions"], declared, true);
  assert.equal(isAction("bot_log"), true);
  assert.equal(botChatActions.has("bot_log"), true);
  for (const action of ["add", "list", "read", "search"])
    assert.equal(needsAppToolApproval("bot_log", { action }), false, action);
  const log = toolHelp("bot_log").instructions;
  for (const form of ['action:"add"', 'action:"list"', 'action:"read"', 'action:"search"'])
    assert.ok(log.includes(form), form);
  assert.match(log, /latest 10 entries of the last 30 days/);
  const remember = toolHelp("bot_remember").instructions;
  assert.match(remember, /work history[^.]*bot_log/);
  assert.match(remember, /memoryFull/);
  offer(["bots", "bot_remember", "sessions"], declared, true);
  assert.doesNotMatch(toolHelp("bot_remember").instructions, /bot_log/);
});

test("desktop reads skip guarded approval but launching and clicking require it", () => {
  offerAsApp(["desktop"]);
  for (const action of ["", "status", "list_apps", "list_windows", "snapshot", "get"])
    assert.equal(needsAppToolApproval("desktop", action ? { action } : {}), false, action);
  for (const action of ["launch", "click", "run"])
    assert.equal(needsAppToolApproval("desktop", { action }), true, action);
  assert.match(toolHelp("desktop").instructions, /run \{script,language\?,timeoutSeconds\?\}/u);
});

test("Tii Overlay offers only desktop, wait, and help and keeps its context compact", async () => {
  const { composeFullContext } = await import("../../integrations/agent-bridge/context.ts");
  offer(
    declared.map(({ name }) => name),
    declared,
    false,
    true,
  );
  const names = dynamicTool().inputSchema.properties.action.enum;
  assert.deepEqual([...names].sort(), ["desktop", "help", "wait"]);
  assert.deepEqual(toolHelp().actions.slice().sort(), names.slice().sort());
  assert.match(description(), /^Tii Overlay tools\./u);
  assert.doesNotMatch(description(), /project|org|Today/u);
  const context = "Tii Overlay safety pause.";
  const full = composeFullContext({ appTools: true, overlay: true, context });
  assert.ok(full.startsWith(`${context}\n`));
  for (const action of ["desktop", "wait"]) {
    assert.ok(full.includes(toolHelp(action).instructions), `${action} help is given up front`);
  }
  assert.match(toolHelp("desktop").instructions, /find\|open/u);
  assert.match(full, /Tool arguments, given here in full/u);
  const desktop = declared.filter(({ name }) => name === "desktop");
  const shared = desktop[0].description;
  offer(["desktop", "wait", "help"], desktop, false, true);
  const sent = composeFullContext({ appTools: true, overlay: true, context });
  const spec = shared.slice(0, shared.indexOf("}") + 1);
  assert.match(spec, /^desktop:\{action:status\|.*timeoutSeconds\?\}$/u);
  assert.ok(sent.includes(spec), "the overlay gets every desktop argument");
  assert.doesNotMatch(sent, /\b(?:never|do not repeat|must not)\b/iu);
  assert.doesNotMatch(sent, /wait_for|browser tool/u);
  assert.doesNotMatch(description(), /help for tool arguments/u);
});

test("a message handed to a live run carries its own window and file notes", async () => {
  const { steerActiveRun } = await import("../../integrations/agent-bridge/run-host.ts");
  const taken = [];
  const deferred = [];
  const host = {
    acceptInput: (message) => void taken.push(message),
    steerAck: (id, status) => deferred.push([id, status]),
  };
  const foundFiles = [{ name: "notes.txt", path: "/home/fixture/notes.txt", kind: "txt" }];
  const untrustedContext = { appName: "Fixture" };
  steerActiveRun(host, {
    type: "steer",
    id: "one",
    prompt: "open notes",
    notes: { foundFiles, untrustedContext },
  });
  steerActiveRun(host, { type: "steer", id: "two", prompt: "plain" });
  assert.match(
    taken[0].prompt,
    /^open notes\n\nT2E untrustedContext.*\n.*Fixture.*\n\nT2E foundFiles/u,
  );
  assert.equal("notes" in taken[0], false);
  assert.equal(taken[1].prompt, "plain");
  steerActiveRun(
    { ...host, acceptInput: undefined },
    { type: "steer", id: "three", prompt: "late" },
  );
  assert.deepEqual(deferred, [["three", "defer"]]);
});
