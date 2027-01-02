import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";
import { afterCommand, commandSignals, commandTopics } from "../src/lib/command-signals.ts";

const samples: Record<string, Record<string, unknown>> = {
  today_control: { action: { kind: "selectSuggestion", thread: "day", selector: "#1" } },
  chrome_link_settings: { change: { scope: "global", org: "mint", profileId: "Default" } },
  delete_archived_sessions: { sessionIds: ["a", "b"] },
  connector_draft_decide: { id: "d", decision: "register" },
  inbox_todo: { org: "o", id: 1, draft: { title: "t", date: "2026-12-12", content: "" } },
  save_app_data: { key: "journal", value: [] },
  mutate_app_record: { key: "providers", id: "p", value: null, expected: null },
  artifact_library: { request: { op: "install" } },
  bot_control: { operation: "save" },
  inbox_action: { request: { kind: "addRule", organization: "personal" } },
  inbox_reply: { organization: "personal", ticket: "t" },
  inbox_sync: { organization: "personal", id: "s" },
  inbox_mark: { org: "personal", id: 1, read: true },
  inbox_save: { source: { org: "personal", id: "s", enabled: true } },
  inbox_remove: { org: "personal", id: "s" },
  jobs_control: {
    action: { kind: "worker", request: { kind: "connect", organization: "personal" } },
  },
};

function recorder() {
  const sent: { topic: string; detail: unknown }[] = [];
  const run = afterCommand((topic, detail) => sent.push({ topic, detail }));
  return { sent, run };
}

test("every table command publishes exactly its listed topics once after the host succeeds", async () => {
  for (const [command, rows] of Object.entries(commandSignals)) {
    const args = samples[command] ?? {};
    const { sent, run } = recorder();
    const host = (_command: string, _args: unknown) => Promise.resolve({ ok: command });
    const value = await run(command, args, host(command, args));
    assert.deepEqual(value, { ok: command }, command);
    assert.deepEqual(
      sent.map((row) => row.topic),
      rows.map((row) => row.topic),
      command,
    );
    assert.equal(new Set(sent.map((row) => row.topic)).size, sent.length, command);
  }
});

test("a failed host call publishes nothing and keeps the original error", async () => {
  for (const command of Object.keys(commandSignals)) {
    const { sent, run } = recorder();
    const failure = new Error(`host refused ${command}`);
    await assert.rejects(run(command, samples[command] ?? {}, Promise.reject(failure)), failure);
    assert.deepEqual(sent, [], command);
  }
});

test("payload topics take their detail from the call arguments", () => {
  assert.deepEqual(commandTopics("chrome_link_settings"), []);
  assert.deepEqual(commandTopics("delete_archived_sessions", samples.delete_archived_sessions), [
    { topic: "sessionsDeleted", detail: ["a", "b"] },
    { topic: "workspaceChange", detail: undefined },
  ]);
  assert.deepEqual(commandTopics("save_app_data", { key: "journal" }), [
    { topic: "recordsChange", detail: "journal" },
  ]);
  assert.deepEqual(commandTopics("mutate_app_record", { key: "providers" }), [
    { topic: "recordsChange", detail: "providers" },
  ]);
  assert.deepEqual(commandTopics("provider_save", {}), [
    { topic: "recordsChange", detail: "providers" },
  ]);
  assert.deepEqual(commandTopics("creative_action", { request: { op: "status" } }), []);
  assert.deepEqual(commandTopics("creative_action", { request: { op: "cancel" } }), [
    { topic: "workspaceChange", detail: undefined },
  ]);
});

test("request kinds and options decide whether a command changes anything", () => {
  assert.deepEqual(commandTopics("artifact_library", { request: { op: "list" } }), []);
  assert.deepEqual(
    commandTopics("artifact_library", { request: { op: "install" } }).map((r) => r.topic),
    ["addonsChange"],
  );
  assert.deepEqual(commandTopics("inbox_todo", { org: "o", id: 1, draft: null }), []);
  assert.deepEqual(commandTopics("connector_draft_decide", { decision: "discard" }), []);
  assert.deepEqual(commandTopics("bot_control", { operation: "get" }), []);
  assert.deepEqual(commandTopics("bot_control", { operation: "save" }), [
    { topic: "workspaceChange", detail: undefined },
  ]);
  assert.deepEqual(
    commandTopics("inbox_action", { request: { kind: "list", organization: "o" } }),
    [],
  );
  assert.deepEqual(
    commandTopics("inbox_action", { request: { kind: "addRule", organization: "o" } }),
    [{ topic: "noticeChange", detail: "o" }],
  );
  assert.deepEqual(
    commandTopics("jobs_control", { action: { kind: "worker", request: { kind: "locations" } } }),
    [],
  );
  assert.deepEqual(
    commandTopics("jobs_control", {
      action: { kind: "worker", request: { kind: "run", input: { kind: "state" } } },
    }),
    [],
  );
  assert.deepEqual(
    commandTopics("jobs_control", {
      action: { kind: "worker", request: { kind: "connect", organization: "o" } },
    }),
    [{ topic: "workersChange", detail: undefined }],
  );
  assert.deepEqual(commandTopics("vault_accounts", { org: "o" }), []);
  assert.deepEqual(commandTopics("update_preferences", { items: [] }), []);
});

test("the command wrappers screens call publish their command's topics once the host succeeds", async (t) => {
  let refused = false;
  let asked = 0;
  const view = await renderComponent(t, {
    setup: `
      import { library } from "./features/artifacts/client";
      import { worker } from "./features/jobs/worker";
      import { signals } from "./lib/signals";
      import { call } from "./lib/workspace";
      window.heard = [];
      for (const topic of ["workspaceChange", "addonsChange", "workersChange"])
        signals[topic].on(() => window.heard.push(topic));
      window.wrappers = {
        archive: () => call("manage_session", { sessionId: "s", archived: true }),
        status: () => call("release_status"),
        install: () => library.install({ origin: "local:/synthetic", commit: null, bundle: {} }, null),
        list: () => library.list(null),
        connect: () => worker({ kind: "connect", organization: "personal" }),
        discover: () => worker({ kind: "discoverHosts" }),
      };
    `,
    component: "<></>",
    invoke: async () => {
      asked++;
      if (refused) throw new Error("The host refused.");
      return {};
    },
  });
  const w = view.doc.defaultView;
  const heardAfter = async (name: string) => {
    w.heard.length = 0;
    const before = asked;
    await w.wrappers[name]();
    assert.equal(asked, before + 1, name);
    return [...w.heard];
  };
  assert.deepEqual(await heardAfter("archive"), ["workspaceChange"]);
  assert.deepEqual(await heardAfter("status"), []);
  assert.deepEqual(await heardAfter("install"), ["addonsChange"]);
  assert.deepEqual(await heardAfter("list"), []);
  assert.deepEqual(await heardAfter("connect"), ["workersChange"]);
  assert.deepEqual(await heardAfter("discover"), []);
  refused = true;
  w.heard.length = 0;
  for (const name of ["archive", "install", "connect"])
    await assert.rejects(w.wrappers[name](), /The host refused\./u, name);
  assert.deepEqual([...w.heard], []);
});

type Args = Record<string, unknown>;
type Heard = { topic: string; detail: unknown };

async function screen(
  t: TestContext,
  setup: string,
  component: string,
  answer: (command: string, args: Args) => unknown,
) {
  const ran: string[] = [];
  const state = { refuse: "" };
  const view = await renderComponent(t, {
    language: "en",
    setup: `
      import { signals } from "./lib/signals";
      ${setup}
      window.heard = [];
      for (const topic of ["noticeChange", "vaultChange"])
        signals[topic].on((detail) => window.heard.push({ topic, detail }));
    `,
    component,
    invoke: async (command: string, args: Args) => {
      if (command === "plugin:event|listen") return 1;
      if (command === "read_profile_section")
        return args.section === "organizations" ? directory : null;
      if (command === state.refuse) throw new Error("The host refused.");
      ran.push(command);
      return answer(command, args);
    },
  });
  const w = view.doc.defaultView;
  const act = async (role: string, name: string, work: (found: HTMLElement) => Promise<void>) => {
    const found = await view.screen.findByRole(role, { name });
    await w.flush(() => work(found));
  };
  const press = (name: string, role = "button") =>
    act(role, name, (found) => view.user.click(found));
  const type = (name: string, text: string) =>
    act("textbox", name, (found) => view.user.type(found, text));
  const heard = (): Heard[] => JSON.parse(JSON.stringify(w.heard));
  const pressRefusedThenAccepted = async (name: string, command: string) => {
    assert.deepEqual(heard(), [], `${name}: nothing was announced before`);
    state.refuse = command;
    await press(name);
    await view.screen.findByText(/The host refused\.|Couldn't import\./u);
    assert.deepEqual(heard(), [], `${command}: a refusal announces nothing`);
    state.refuse = "";
    ran.length = 0;
    await press(name);
    await view.find(() => ran.includes(command), command);
  };
  const announced = async (command: string, expected: Heard[]) => {
    await view.find(() => heard().length >= expected.length, `${command} announcement`);
    assert.deepEqual(heard(), expected, command);
    w.heard.length = 0;
  };
  return { press, type, pressRefusedThenAccepted, announced };
}

const directory = {
  organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
  accounts: [],
  defaults: [],
  current: "personal",
};

const inbox: Record<string, unknown> = {
  sources: [{ id: "mail", name: "Mail", service: "generic", place: "" }],
  rules: [],
  list: [
    {
      id: 7,
      title: "Quote",
      body: "Can you send it?",
      sender: "Alex",
      place: "",
      bucket: "reply",
      score: 1,
      unread: true,
      canReply: true,
      todo: null,
      sourceName: "Mail",
      replyState: null,
    },
  ],
  draftReply: { ticket: "ticket-1", source: "Mail", target: "Alex", body: "Tomorrow." },
};

test("saving a rule, syncing a source and sending a reply in the inbox each announce new notices", async (t) => {
  const notices = [{ topic: "noticeChange", detail: "personal" }];
  const { press, type, pressRefusedThenAccepted, announced } = await screen(
    t,
    'import InboxPanel from "./features/inbox/InboxPanel";',
    "<InboxPanel />",
    (command, args) =>
      command === "inbox_action" ? inbox[String((args.request as Args).kind)] : null,
  );
  await pressRefusedThenAccepted("Sync · Mail", "inbox_sync");
  await announced("inbox_sync", notices);

  await press("Notification rules");
  await type("Match text", "invoice");
  await pressRefusedThenAccepted("Save rule", "inbox_action");
  await announced("inbox_action", notices);

  await press("Reply");
  await type("Reply text", "Tomorrow.");
  await press("Review reply");
  await pressRefusedThenAccepted("Confirm and send", "inbox_reply");
  await announced("inbox_reply", notices);
});

test("importing keys or moving accounts from another profile announces the changed vault", async (t) => {
  const entries = [{ id: "key-1", name: "EXAMPLE_KEY" }];
  for (const [only, choose, accept, command] of [
    ["api-key", "Import .env…", "Import selected keys", "import_env_credentials"],
    [
      "transfer",
      "Transfer from a T2E profile…",
      "Import selected accounts",
      "apply_vault_transfer",
    ],
  ] as const) {
    const { press, pressRefusedThenAccepted, announced } = await screen(
      t,
      'import { EnvImport } from "./features/organizations/EnvImport";',
      `<EnvImport organization="personal" only="${only}" />`,
      (asked) => (asked.startsWith("choose_") ? { ticket: "ticket-1", entries } : null),
    );
    await press(choose);
    await press("EXAMPLE_KEY", "checkbox");
    await pressRefusedThenAccepted(accept, command);
    await announced(command, [{ topic: "vaultChange", detail: null }]);
  }
});
