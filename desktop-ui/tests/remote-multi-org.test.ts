import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { composerScenario } from "../../tests/desktop/composer-scenario.mjs";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build, transformUi as transformSync } from "../../tests/support/ui.mjs";

const src = resolve(import.meta.dirname, "../src");
const NOW = Date.UTC(2026, 0, 1);

function freezeClock(w: typeof globalThis) {
  const RealDate = w.Date;
  w.Date = class extends RealDate {
    constructor(...args: unknown[]) {
      super(...((args.length ? args : [NOW]) as [number]));
    }
    static now() {
      return NOW;
    }
  };
}
const bundle = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
      import {createRoot} from "react-dom/client";
      import {CloudBuildApprovals} from "./components/cloud-build-approvals";
      window.approvals = (org,canExecute) => createRoot(document.getElementById("root")).render(<CloudBuildApprovals org={org} project="sample" accountId="cloud" canExecute={canExecute} />);
      import {gitOp} from "./lib/session-git";
      window.gitOp = gitOp;
      import {openBotPage} from "./lib/bots";
      import {openCaptureSource} from "./lib/capture-records";
      window.openBotPage=openBotPage;
      window.openCaptureSource=openCaptureSource;
      import {phoneError} from "./lib/remote-pairing";
      import * as packs from "./lib/phone-pack";
      import {currentText} from "./lib/translation";
      window.packs=packs; window.currentText=currentText;
      import {remoteCall} from "./lib/workspace";
      window.phoneError = phoneError;
      window.remoteCall = remoteCall;
      import RemoteApp from "./components/remote-app";
      import {QRCodeSVG} from "qrcode.react";
      import {renderToStaticMarkup} from "react-dom/server";
      import {RemoteSettings} from "./components/remote-settings";
      import {hostCommand} from "./lib/host-commands";
      import {setOrganizations} from "./lib/orgs";
      setOrganizations([{id:"personal",name:"Personal"},{id:"work",name:"Work"}]);
      window.hostCommand = hostCommand;
      window.qr = value => renderToStaticMarkup(<QRCodeSVG value={value} marginSize={4} />);
      import {Toaster} from "./components/ui/toast";
      import {signals} from "./lib/signals";
      window.signals = signals;
      window.phone = () => createRoot(document.getElementById("root")).render(<><RemoteApp /><Toaster /></>);
      window.mount = () => createRoot(document.getElementById("root")).render(<RemoteSettings />);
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

async function setup(t: TestContext) {
  const issued: unknown[] = [];
  const polls = { status: 0 };
  let pendingCodeId: string | null = null;
  const view = mountDesktop(
    (await bundle).outputFiles[0].text,
    {
      async invoke(command: string, args: { action: { kind: string } }) {
        if (command === "workspace_query") return { projects: [], sessions: [], bots: [] };
        assert.equal(command, "remote_control");
        if (args.action.kind === "status") {
          polls.status += 1;
          return {
            pendingCodeId,
            url: "https://phone.test",
            devices: [
              { id: "1", organizations: ["personal", "work"], organization: "personal" },
              { id: "2", organization: "work" },
            ],
          };
        }
        issued.push(structuredClone(args));
        pendingCodeId = "code";
        return { id: pendingCodeId, code: "12345678", expires: NOW / 1000 + 300 };
      },
    },
    { configureWindow: freezeClock },
  );
  t.after(() => view.close());
  return { ...view, issued, polls, host: view.doc.defaultView.hostCommand };
}

test("remote settings retain both checks, remove just one and issue the selected scope", async (t) => {
  const view = await setup(t);
  view.doc.defaultView.mount();
  await view.button("원격 연결 끄기");
  const create = view.doc.querySelector(".remote-pair-actions button");
  const checks = [...view.doc.querySelectorAll('.remote-organizations [role="checkbox"]')];
  const toggle = async (index: number) => {
    const check = checks[index];
    const before = check.getAttribute("aria-checked");
    check.click();
    await view.find(() => check.getAttribute("aria-checked") !== before, "checkbox toggle");
  };
  assert.equal(create.disabled, true);
  await toggle(0);
  await toggle(1);
  assert.deepEqual(
    checks.map((c) => c.getAttribute("aria-checked")),
    ["true", "true"],
  );
  await toggle(0);
  assert.deepEqual(
    checks.map((c) => c.getAttribute("aria-checked")),
    ["false", "true"],
  );
  await toggle(1);
  assert.equal(create.disabled, true);
  await toggle(0);
  await toggle(1);
  await view.click("코드 발급");
  assert.deepEqual(view.issued, [
    { action: { kind: "issue", organizations: ["personal", "work"], writable: false } },
  ]);
});

test("remote_code rejects empty selections and sends distinct IDs and explicit write permission", async (t) => {
  const { host, issued } = await setup(t);
  for (const organizations of [undefined, "work", [], [" ", null]]) {
    await assert.rejects(host("remote_code", { organizations }), /하나 이상/);
  }
  await host("remote_code", { organizations: [" personal ", "work", "work", ""], execute: true });
  assert.deepEqual(issued, [
    { action: { kind: "issue", organizations: ["personal", "work"], writable: true } },
  ]);
});

test("remote_status prefers an array and accepts legacy single organization devices", async (t) => {
  const { host } = await setup(t);
  const status = await host("remote_status");
  assert.deepEqual(
    structuredClone(status.devices.map((d: { organizations: string[] }) => d.organizations)),
    [["personal", "work"], ["work"]],
  );
});

test("remote settings render the pairing URL as a QR and copy the raw digits", async (t) => {
  const view = await setup(t);
  const w = view.doc.defaultView;
  let copied = "";
  Object.defineProperty(w.navigator, "clipboard", {
    value: {
      writeText: async (code: string) => {
        copied = code;
      },
    },
  });
  w.mount();
  await view.button("원격 연결 끄기");
  view.doc.querySelector('.remote-organizations [role="checkbox"]').click();
  await view.click("코드 발급");
  const code = await view.find(() => view.doc.querySelector(".pair-code strong"), "pairing code");
  assert.equal(code.textContent, "1234 5678");
  const pollsWithCode = view.polls.status;
  await view.find(
    () => view.polls.status >= pollsWithCode + 2,
    "status polls while the code is open",
  );
  assert.ok(view.doc.querySelector(".pair-code strong"), "a code the Mac still holds stays open");
  const expected = view.doc.createElement("div");
  expected.innerHTML = w.qr("https://phone.test/remote#code=12345678");
  const modules = (root: ParentNode) =>
    root.querySelector("svg path:last-child")?.getAttribute("d");
  assert.ok(modules(expected));
  await view.find(() => view.doc.querySelector(".pair-code > svg"), "pairing QR code");
  assert.equal(modules(view.doc.querySelector(".pair-code")), modules(expected));
  await view.click("코드 복사");
  assert.equal(copied, "12345678");
  await view.click("코드 숨기기");
  await view.find(() => !view.doc.querySelector(".pair-code"), "pairing code hidden");
  await view.click("코드 보기");
  await view.find(() => view.doc.querySelector(".pair-code strong"), "pairing code shown again");
});

test("RemoteApp fills leading zeros and scrubs pairing credentials without losing deep links", async (t) => {
  for (const [suffix, expected] of [
    ["#code=01234567", "01234567"],
    ["&code=12345678", "12345678"],
    ["#code=123abc45", ""],
  ]) {
    const view = mountDesktop(
      (await bundle).outputFiles[0].text,
      {},
      { path: `/remote?project=test${suffix}` },
    );
    t.after(() => view.close());
    const w = view.doc.defaultView;
    w.fetch = async () => ({ ok: false, status: 401, json: async () => ({ error: "Pair" }) });
    w.phone();
    const input = await view.find(
      () => view.doc.querySelector('input[inputmode="numeric"]'),
      "phone login",
    );
    assert.equal(input.value, expected);
    assert.equal(w.location.search, "?project=test");
    assert.equal(w.location.hash, "");
    assert.ok(view.doc.querySelector('img[src="/brand/t2e-face-128.webp"][alt="티투이"]'));
  }
});

async function afterOtherAnswers() {
  for (let pass = 0; pass < 2; pass++) await new Promise((resolve) => setImmediate(resolve));
}

const first = "aaaaaaaa-1111-4222-8333-444444444444";
const second = "bbbbbbbb-1111-4222-8333-444444444444";
async function paired(
  t: TestContext,
  full: boolean,
  writable: boolean,
  withBot = false,
  generation = false,
  login = false,
  withDrawers = false,
) {
  const view = mountDesktop(
    (await bundle).outputFiles[0].text,
    {},
    { path: "/remote", visible: true, configureWindow: freezeClock },
  );
  t.after(() => view.close());
  view.doc.documentElement.lang = "ko";
  const w = view.doc.defaultView;
  w.HTMLCanvasElement.prototype.getContext = () => null;
  const calls = new Set<string>();
  const organizations = full ? [first, second, "personal"] : [first];
  const projects: { id: string; name: string; org: string; path: string; assistant?: boolean }[] = [
    { id: "project", name: "Notes", org: first, path: "" },
  ];
  projects.push({ id: `today:${first}`, name: "Legacy", org: first, path: "", assistant: true });
  if (full) projects.push({ id: "today", name: "오늘", org: "all", path: "", assistant: true });
  const session = {
    id: "desktop",
    projectId: "today",
    provider: "codex",
    title: "Daily",
    messages: [],
    status: writable ? "idle" : "running",
    runId: "turn",
    updatedAt: "2026-01-01",
    activities: [],
    approvals: [{ id: "approval", kind: "approval", title: "Approve?", details: "" }],
    settingsHistory: [],
    context: "",
  };
  if (login)
    Object.assign(session, {
      approvals: [
        {
          id: "login-code:phone",
          kind: "loginCode",
          title: "Example (문자) 인증번호",
          details: "",
          code: {
            address: "https://fixture.test",
            kind: "secret",
            fields: [
              { name: "앞", label: "First" },
              { name: "뒤", label: "Second" },
            ],
            expiresAt: NOW + 300000,
          },
        },
      ],
    });
  const task = {
    ...session,
    id: "nested",
    projectId: "project",
    title: "Task",
    kind: "bot-task",
    botId: "writer",
    approvals: [{ id: "nested-request", kind: "approval", title: "Nested task?", details: "" }],
  };
  const botChat = {
    ...session,
    id: "chat",
    projectId: "writer",
    title: "Writer",
    botId: "writer",
    kind: "bot-chat",
    approvals: [],
  };
  const source = {
    ...session,
    id: "source",
    projectId: "project",
    title: "Source",
    approvals: [],
    provider: "claude",
    model: "opus",
    permissionMode: "ask",
    summaryOnly: true,
  };
  const sessions = full ? [session] : [];
  if (withBot) sessions.push(task, botChat, source);
  const decisions: string[] = [];
  const messages = [{ id: "1", role: "user", text: "From desktop", request: "previous" }];
  const sent: {
    prompt: string;
    projectId: string;
    sessionId: string;
    permissionMode: string;
    model: string;
    provider: string;
  }[] = [];
  let name = "First Team";
  let syncError = 0;
  const frames: string[] = [];
  new w.MutationObserver(() => frames.push(view.doc.body.textContent)).observe(view.doc.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  const page = { html: "", checks: 0 };
  const toggles: { id: string; expected: boolean; enabled: boolean }[] = [];
  let routines = [
    {
      id: "routine",
      name: "Morning check",
      spaceId: "project",
      provider: "claude",
      model: "",
      effort: null,
      prompt: "Check the build",
      enabled: true,
      location: "Mac",
      sessionId: null,
      whenBusy: "queue",
      nextRun: "2030-01-02T00:00:00.000Z",
      repeat: "daily",
      scheduleKind: "clock",
      cron: "",
      precheckCommand: "",
      precheckTimeoutSecs: 15,
      afterRoutine: null,
      afterStatus: null,
      lastStatus: null,
      lastSession: null,
    },
  ];
  w.fetch = async (url: string, init: RequestInit) => {
    if (url === "/remote")
      return {
        ok: !!page.html,
        text: async () => {
          page.checks++;
          return page.html;
        },
      };
    const { command, args } = JSON.parse(String(init.body));
    const ok = (value: unknown) => ({ ok: true, json: async () => value });
    if (url === "/api/command") return ok({ organizations, writable });
    calls.add(command);
    const result = (value: unknown) => ok({ result: value });
    if (command === "organizations") {
      const rows = [
        { id: first, name },
        { id: "personal", name: "Personal" },
        { id: second, name: second },
      ].filter((row) => organizations.includes(row.id));
      await afterOtherAnswers();
      return result(rows);
    }
    if (command === "bot_control") {
      if (args.operation === "decideNext") decisions.push(args.input.gateId);
      return result({ sessionId: "chat" });
    }
    if (generation && command === "creative_action") {
      assert.equal(args.request.org, first);
      assert.equal(args.request.op, "status");
      return result([
        {
          id: "job",
          sessionId: args.request.sessionId || "nested",
          org: first,
          engine: "Engine",
          model: "Model",
          prompt: "Harbor",
          state: "blocked",
          saved: true,
          title: "Task",
          created: 1,
        },
      ]);
    }
    if (generation && command === "creative_index")
      return result({ items: [], unavailable: [], total: 0 });
    if (command === "start_work") {
      sent.push(args);
      messages.push({
        id: String(messages.length + 1),
        role: "user",
        text: args.prompt,
        request: args.clientMessageId,
      });
      return result(session.id);
    }
    if (command === "workspace_sync" && syncError) {
      return {
        ok: false,
        status: syncError,
        json: async () => ({
          language: "en",
          error:
            syncError === 400
              ? "Choose a pending suggestion."
              : "This action is unavailable for this device",
        }),
      };
    }
    if (command === "workspace_sync")
      return result({
        epoch: "test",
        revision: 1,
        reset: true,
        projects,
        sessions,
        bots: [
          {
            id: "writer",
            responsibility: "Draft",
            name: "Writer",
            org: first,
            scope: { kind: "orgs", orgs: [first] },
            status: "active",
            sessionIds: withBot ? ["nested"] : [],
            chatSessionId: withBot ? "chat" : undefined,
            next: withBot
              ? [
                  {
                    id: "gate",
                    phase: "review",
                    text: "Review next",
                    recommendation: "Wait",
                    risk: "read",
                  },
                ]
              : [],
            chatHistory: [],
            taskInfo: {},
            plans: [],
            order: 0,
          },
        ],
        order: { projects: projects.map((p) => p.id), sessions: sessions.map((s) => s.id) },
        details: Object.hasOwn(args.request.details, "desktop")
          ? [
              {
                id: "desktop",
                metadata: session,
                reset: true,
                messageCount: messages.length,
                messages: messages.map((message, index) => ({ index, message })),
              },
            ]
          : [],
      });
    if (command === "reply_snapshot")
      return result({
        sessionId: args.sessionId,
        runId: "turn",
        sequence: 1,
        updatedAt: "2026-01-01T00:00:01Z",
        messages: [{ id: "live:turn", role: "assistant", text: "Live answer" }],
      });
    if (command === "project_memories")
      return result([
        { id: "10", projectId: "project", title: "Memory", content: "Notes", kind: "note" },
      ]);
    if (command === "code_view") {
      if (args.what === "file" && args.input.path === "docs/guide.md")
        return result({ after: { text: "# Phone guide\n\n[notes](../notes.txt)" } });
      if (args.what === "file") return result({ after: { text: "Phone example" } });
      if (args.what === "page") return result({ url: `/api/page/tok/${args.input.path}` });
      return result({
        files: [{ path: "notes.txt" }, { path: "page.html" }, { path: "docs/guide.md" }],
      });
    }
    if (command === "project_diff")
      return result({ status: "M notes.txt", diff: "+ Example diff" });
    if (command === "deployment_dashboard")
      return result({
        org: args.org,
        accounts: [
          {
            account: { id: "cloud", label: "Release account", service: "vercel", org: args.org },
            rows: [],
            groups: [],
            checkedAt: null,
          },
        ],
      });
    if (command === "answer_work") {
      if (
        args.approvalId === "login-code:phone" &&
        args.allow &&
        args.answers.loginCode === JSON.stringify(["7Q4X19", " a-! "])
      ) {
        decisions.push(args.sessionId);
        Object.assign(session, { approvals: [], loginCodeStatus: "filled" });
      }
      if (args.sessionId === "nested" && args.approvalId === "nested-request" && args.allow) {
        decisions.push(args.sessionId);
        task.approvals = [];
      }
      const isApproved =
        args.sessionId === "desktop" && args.approvalId === "approval" && args.allow;
      if (isApproved) session.approvals = [];
      return result({});
    }
    if (command === "today_overview" && !withDrawers)
      return result({ openThreads: [], suggestions: [] });
    if (command === "inbox_state" && !withDrawers) return result({ items: [], sources: [] });
    if (command === "today_overview")
      return result({
        openThreads: [
          {
            id: "routine:a",
            org: first,
            sourceKind: "routine",
            sourceId: "a",
            routineId: "a",
            sourceRef: "routine:#a",
            title: "Phone reminder",
          },
        ],
        suggestions: [],
      });
    if (command === "inbox_state")
      return result({
        items: [
          {
            id: "12",
            org: first,
            title: "Phone notice",
            body: "Details",
            timestamp: new Date(NOW).toISOString(),
            service: "fixture",
            important: true,
            read: false,
          },
        ],
        sources: [],
      });
    if (command === "list_routines") return result(routines);
    if (command === "chat_routine_toggle") {
      const { id, expected, enabled } = args;
      toggles.push({ id, expected, enabled });
      routines = routines.map((routine) => (routine.id === id ? { ...routine, enabled } : routine));
      return result(routines.find((routine) => routine.id === id));
    }
    if (command === "remove_routine") {
      routines = routines.filter((routine) => routine.id !== args.id);
      return result(routines);
    }
    return result([]);
  };
  w.phone();
  return {
    ...view,
    page,
    calls,
    sent,
    frames,
    decisions,
    toggles,
    rejectSync(status: number) {
      syncError = status;
      w.dispatchEvent(new w.Event("online"));
    },
    rename() {
      name = "Renamed Team";
      w.dispatchEvent(new w.Event("online"));
    },
  };
}

function checkPhoneCommands(calls: Set<string>) {
  const rpc = ["rpc.rs", "rpc/actions.rs"]
    .map((file) => readFileSync(resolve(src, "../../src-tauri/src/remote", file), "utf8"))
    .join("\n");
  for (const command of calls)
    assert.match(rpc, new RegExp(`"${command}"\\s*(?:\\||=>|if )`), command);
}

test("login card is available on phone and can be answered from notifications", async (t) => {
  const view = await paired(t, true, true, false, false, true);
  const doc = view.doc;
  await view.find(() => doc.querySelector(".login-code-card input"), "phone code card");
  await view.click("메뉴 열기");
  await view.click("알림함");
  const input = await view.find(
    () => doc.querySelector(".notification-inbox .login-code-card input"),
    "notification code",
  );
  input.value = "7Q4X19";
  const secondInput = doc.querySelectorAll(".notification-inbox .login-code-card input")[1];
  secondInput.value = " a-! ";
  secondInput.dispatchEvent(
    new doc.defaultView.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  await view.find(() => view.decisions.includes("desktop"), "phone answer");
  await view.find(() => !doc.querySelector(".login-code-card"), "card removed");
  assert.ok(view.frames.every((frame) => !frame.includes("7Q4X19")));
});

test("phone keeps a draft after 403 and unpairs after 401", async (t) => {
  const view = await paired(t, true, true);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  const w = view.doc.defaultView;
  const input = view.doc.querySelector(".remote-compose-dock textarea");
  Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value")?.set?.call(
    input,
    "Draft",
  );
  input.dispatchEvent(new w.Event("input", { bubbles: true }));
  view.rejectSync(400);
  await view.find(() => view.doc.querySelector(".remote-sync-notice"), "business error");
  assert.match(
    view.doc.querySelector(".remote-sync-notice").textContent,
    /Choose a pending suggestion/u,
  );
  view.rejectSync(403);
  await view.find(() => {
    const notice = view.doc.querySelector(".remote-sync-notice");
    return notice && !notice.textContent.includes("Choose a pending suggestion");
  }, "access notice");
  assert.equal(view.doc.querySelector(".remote-compose-dock textarea").value, "Draft");
  view.rejectSync(401);
  await view.find(() => view.doc.body.textContent.includes("연결 코드를 입력"), "unpaired");
  assert.ok(!view.doc.querySelector(".remote-compose-dock textarea"));
});
test("a bot link opens next approvals and answers delegated tasks on the right thread", async (t) => {
  const view = await paired(t, true, true, true);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  view.doc.defaultView.openBotPage("writer");
  await view.find(() => view.doc.body.textContent.includes("Review next"), "next gate");
  view.doc.querySelector(".bot-next-approval button").click();
  await view.find(() => view.decisions.includes("gate"), "gate decision");
  await view.find(() => view.doc.body.textContent.includes("Nested task?"), "nested approval");
  await view.click("이번만 허용");
  await view.find(() => view.decisions.includes("nested"), "nested decision");
});
test("a bot chat stays open across syncs when its space is not a listed project", async (t) => {
  const view = await paired(t, true, true, true);
  const w = view.doc.defaultView;
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  w.openBotPage("writer");
  const opened = () => w.localStorage.getItem("t2e.remote.lastConversation") || "";
  await view.find(() => opened().includes("session=chat"), "bot chat");
  await view.click("메뉴 열기");
  view.rename();
  await view.find(
    () => /Renamed Team|이 대화를 열 수 없어요/.test(view.doc.body.textContent),
    "a sync applied while the bot chat is open",
  );
  assert.doesNotMatch(view.doc.body.textContent, /이 대화를 열 수 없어요/);
  await view.click("메뉴 닫기");
  await view.find(() => !view.doc.querySelector(".remote-drawer"), "closed menu");
  assert.equal(view.doc.querySelector(".remote-heading h1")?.textContent, "Writer");
  assert.match(opened(), /project=writer&session=chat/);
  assert.equal(w.location.search, "", "the open conversation stays out of the address");
});
test("source links reset model and permission before sending", async (t) => {
  const view = await paired(t, true, true, true);
  const w = view.doc.defaultView;
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  w.openCaptureSource({ sessionId: "source", messageId: "1" });
  await view.find(
    () => (w.localStorage.getItem("t2e.remote.lastConversation") || "").includes("source"),
    "source conversation",
  );
  const input = view.doc.querySelector(".remote-compose-dock textarea");
  Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value")?.set?.call(
    input,
    "from card",
  );
  input.dispatchEvent(new w.Event("input", { bubbles: true }));
  await view.click("전송");
  await view.find(() => view.sent.length > 0, "source send");
  const { sessionId, provider, permissionMode, model } = view.sent[0];
  assert.deepEqual(
    { sessionId, provider, permissionMode, model },
    { sessionId: "source", provider: "claude", permissionMode: "ask", model: "opus" },
  );
});
test("the loading screen on the phone covers the composer and does not scroll with the messages", async (t) => {
  const view = await paired(t, true, true, true);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  assert.ok(!view.doc.querySelector(".chat-loading"));
  view.doc.defaultView.openCaptureSource({ sessionId: "source", messageId: "1" });
  const cover = await view.find(() => view.doc.querySelector(".chat-loading"), "loading screen");
  assert.ok(!cover.closest(".remote-messages"), "outside the scrolled list");
  assert.ok(cover.parentElement.querySelector("textarea"), "over the composer too");
});
test("leaving the phone screen while dictating stops the mic and keeps the words in the composer", async (t) => {
  const view = await paired(t, true, true, true);
  const w = view.doc.defaultView;
  const mic = { stopped: 0, hear: (_text: string) => {} };
  w.isTauri = false;
  w.isSecureContext = true;
  w.SpeechRecognition = class {
    onstart?: () => void;
    onresult?: (event: { results: { transcript: string }[][] }) => void;
    start() {
      mic.hear = (transcript) => this.onresult?.({ results: [[{ transcript }]] });
      this.onstart?.();
    }
    stop() {
      mic.stopped++;
    }
    abort() {
      mic.stopped++;
    }
  };
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  const composer = await view.find(() => view.doc.querySelector("textarea"), "composer");
  await view.click("마이크로 입력");
  await view.button("음성 입력 완료");
  mic.hear("said before leaving");
  await view.find(
    () => view.doc.querySelector(".voice-input output")?.textContent === "said before leaving",
    "live transcript",
  );
  Object.defineProperty(view.doc, "hidden", { configurable: true, value: true });
  view.doc.dispatchEvent(new w.Event("visibilitychange"));
  await view.find(() => composer.value === "said before leaving", "kept words");
  assert.ok(mic.stopped > 0);
  mic.hear("said after leaving");
  await view.button("마이크로 입력");
  assert.equal(composer.value, "said before leaving");
});
function phoneMicrophone(w: Window & typeof globalThis) {
  const mic = { hear: (_text: string) => {} };
  Object.assign(w, { isTauri: false, isSecureContext: true });
  Object.assign(w, {
    SpeechRecognition: class {
      onstart?: () => void;
      onresult?: (event: { results: { transcript: string }[][] }) => void;
      start() {
        mic.hear = (transcript) => this.onresult?.({ results: [[{ transcript }]] });
        this.onstart?.();
      }
      stop() {}
      abort() {}
    },
  });
  return mic;
}
const micButton = (doc: Document) =>
  [...doc.querySelectorAll("button")].find(
    (el) => el.getAttribute("aria-label") === "마이크로 입력",
  );
test("words dictated in one phone conversation never land in the next one", async (t) => {
  const view = await paired(t, true, true, true);
  const w = view.doc.defaultView;
  const mic = phoneMicrophone(w);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  await view.click("마이크로 입력");
  await view.button("음성 입력 완료");
  mic.hear("meant for Today");
  await view.find(
    () => view.doc.querySelector(".voice-input output")?.textContent === "meant for Today",
    "live transcript",
  );
  w.openCaptureSource({ sessionId: "source", messageId: "1" });
  await view.find(
    () => (w.localStorage.getItem("t2e.remote.lastConversation") || "").includes("source"),
    "the other conversation",
  );
  await view.button("마이크로 입력");
  mic.hear("late words");
  await afterOtherAnswers();
  const composer = view.doc.querySelector(".remote-compose-dock textarea");
  assert.equal(composer.value, "");
  assert.doesNotMatch(view.doc.body.textContent, /meant for Today|late words/);
});
test("a read-only phone offers no dictation into its composer", async (t) => {
  const view = await paired(t, true, false);
  phoneMicrophone(view.doc.defaultView);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  const button = await view.find(() => micButton(view.doc), "microphone button");
  assert.equal(button.disabled, true);
});
test("the phone offers Add to Home Screen only after the browser allows it, opens the prompt on a tap, and keeps the chosen theme", async (t) => {
  const view = await paired(t, true, true);
  const w = view.doc.defaultView;
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  const offer = () =>
    [...view.doc.querySelectorAll(".remote-drawer button")].find((el) =>
      el.textContent.includes("홈 화면에 추가"),
    );
  await view.click("메뉴 열기");
  await view.find(() => view.doc.querySelector(".remote-drawer"), "menu");
  assert.ok(!offer());
  let prompts = 0;
  const request = Object.assign(new w.Event("beforeinstallprompt", { cancelable: true }), {
    prompt: async () => {
      prompts++;
    },
  });
  w.dispatchEvent(request);
  assert.equal(request.defaultPrevented, true);
  const button = await view.find(offer, "home screen offer");
  assert.equal(prompts, 0);
  button.click();
  await view.find(() => prompts === 1, "install prompt");
  await view.find(() => !offer(), "offer used once");
  w.dispatchEvent(
    Object.assign(new w.Event("beforeinstallprompt", { cancelable: true }), {
      prompt: async () => {},
    }),
  );
  await view.find(offer, "offer again");
  w.dispatchEvent(new w.Event("appinstalled"));
  await view.find(() => !offer(), "installed");
  const dark = await view.find(
    () =>
      [...view.doc.querySelectorAll('.remote-theme [role="tab"]')].find(
        (el) => el.textContent === "다크",
      ),
    "dark theme",
  );
  dark.dispatchEvent(new w.MouseEvent("mousedown", { bubbles: true, button: 0 }));
  dark.click();
  await view.find(() => view.doc.documentElement.classList.contains("dark"), "dark page");
  assert.equal(w.localStorage.getItem("t2e.remote.theme"), "dark");
});
test("the phone keeps a conversation it just left and returns to Today after a long absence", async (t) => {
  const view = await paired(t, true, true, true);
  const w = view.doc.defaultView;
  const opened = () => w.localStorage.getItem("t2e.remote.lastConversation") || "";
  const comeBackAfter = (minutes: number) => {
    w.localStorage.setItem("t2e.remote.leftAt", String(NOW - minutes * 60_000));
    view.doc.dispatchEvent(new w.Event("visibilitychange"));
    w.dispatchEvent(new w.Event("online"));
  };
  await view.find(() => opened().includes("project=today"), "today");
  const today = opened();
  w.openCaptureSource({ sessionId: "source", messageId: "1" });
  await view.find(() => opened().includes("source"), "source conversation");
  comeBackAfter(1);
  view.rename();
  await view.find(
    () =>
      view.doc.querySelector(".remote-heading small")?.textContent === "Renamed Team / Notes" ||
      !opened().includes("source"),
    "a sync applied after coming back",
  );
  assert.match(opened(), /source/);
  comeBackAfter(11);
  await view.find(() => opened() === today, "back in today");
  assert.equal(w.location.search, "");
});
test("an open phone screen reloads itself when a part it needs is gone because the Mac app changed", async (t) => {
  const view = await paired(t, true, true, true);
  const w = view.doc.defaultView;
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  const loaded = view.doc.createElement("script");
  loaded.setAttribute("type", "module");
  loaded.setAttribute("src", "/assets/old.js");
  view.doc.head.append(loaded);
  const keptPlaceAt = () => Number(w.localStorage.getItem("t2e.remote.leftAt")) || 0;
  view.page.html = '<script type="module" src="/assets/old.js"></script>';
  w.dispatchEvent(new w.Event("vite:preloadError"));
  await view.find(() => view.page.checks === 1, "build check");
  assert.equal(keptPlaceAt(), 0, "the same build is left alone");
  view.page.html = '<script type="module" src="/assets/new.js"></script>';
  w.dispatchEvent(new w.Event("vite:preloadError"));
  await view.find(() => keptPlaceAt() === NOW, "reload that keeps the open conversation");
});
test("the phone opens routines from its menu and asks twice before removing one", async (t) => {
  const view = await paired(t, true, true, true);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  await view.click("메뉴 열기");
  const menu = view.doc.querySelector('nav[aria-label="티투이 메뉴"]')?.textContent ?? "";
  const order = ["배포", "일지·할 일", "루틴"].map((label) => menu.indexOf(label));
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], menu);
  await view.click("루틴");
  await view.find(
    () => view.calls.has("list_routines") && view.doc.body.textContent.includes("Morning check"),
    "routines page",
  );
  await view.click("삭제");
  await view.find(
    () => view.doc.body.textContent.includes("한 번 더 눌러 삭제"),
    "asked to tap again",
  );
  assert.ok(!view.calls.has("remove_routine"));
  await view.click("한 번 더 눌러 삭제");
  await view.find(
    () => view.calls.has("remove_routine") && !view.doc.body.textContent.includes("Morning check"),
    "removed",
  );
  checkPhoneCommands(view.calls);
});
test("the phone turns a routine off and on with its switch", async (t) => {
  const view = await paired(t, true, true, true);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  view.doc.defaultView.signals.openRoutine.send({});
  const toggle = await view.find(
    () => view.doc.querySelector('[role="switch"][aria-label="Morning check 예약"]'),
    "routine switch",
  );
  const shows = (on: boolean) => () =>
    toggle.getAttribute("aria-checked") === String(on) && !toggle.disabled;
  assert.ok(shows(true)());
  toggle.click();
  await view.find(shows(false), "off and saved");
  toggle.click();
  await view.find(shows(true), "on and saved");
  assert.deepEqual(view.toggles, [
    { id: "routine", expected: true, enabled: false },
    { id: "routine", expected: false, enabled: true },
  ]);
  checkPhoneCommands(view.calls);
});
test("the phone opens the journal from its menu and a routine request opens the routines page", async (t) => {
  const view = await paired(t, true, true, true);
  const w = view.doc.defaultView;
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  await view.click("메뉴 열기");
  await view.click("일지·할 일");
  await view.find(
    () => view.calls.has("read_app_data") && view.doc.body.textContent.includes("할 일 추가"),
    "journal page",
  );
  w.signals.openRoutine.send({});
  await view.find(() => view.doc.body.textContent.includes("Morning check"), "routines page");
  assert.ok(!view.doc.body.textContent.includes("Mac 전용 기능이에요"));
  checkPhoneCommands(view.calls);
});
test("a read-only phone sees the journal and routines without the buttons that change them", async (t) => {
  const view = await paired(t, true, false);
  const buttons = () => [...view.doc.querySelectorAll("button")];
  const named = (label: string) => buttons().filter((b) => b.textContent.trim() === label);
  await view.click("메뉴 열기");
  await view.click("루틴");
  await view.find(() => view.doc.body.textContent.includes("Morning check"), "routines page");
  assert.equal(named("수정").length + named("삭제").length, 0);
  assert.ok(named("루틴 추가").every((b) => b.disabled));
  assert.equal(view.doc.querySelector('[role="switch"]')?.disabled, true);
  await view.click("메뉴 열기");
  await view.click("일지·할 일");
  await view.find(() => view.calls.has("read_app_data"), "journal page");
  assert.equal(named("할 일 추가").length + named("일지 작성").length, 0);
});
test("partial phone loads names before rendering and explains why Today is unavailable", async (t) => {
  const view = await paired(t, false, true);
  await view.click("메뉴 열기");
  await view.find(
    () => view.doc.querySelector(".remote-drawer nav > section > div > h3"),
    "project group",
  );
  assert.match(view.doc.body.textContent, /오늘을 쓰려면 모든 조직을 공유해 다시 연결해 주세요/);
  assert.doesNotMatch(view.doc.body.textContent, /오늘 대화|Legacy/);
  assert.equal(view.doc.querySelectorAll(".remote-folder").length, 1);
  assert.equal(view.doc.querySelector(".remote-heading small").textContent, "First Team / Notes");
  assert.equal(
    view.doc.querySelector(".remote-drawer nav > section > div > h3").textContent,
    "First Team",
  );
  assert.equal(view.doc.querySelector(".remote-bots h4").textContent, "First Team");
  view.rename();
  await view.find(
    () => view.doc.querySelector(".remote-bots h4")?.textContent === "Renamed Team",
    "bot group rename",
  );
  await view.find(() => view.doc.body.textContent.includes("Renamed Team"), "renamed organization");
  assert.ok(view.frames.every((frame) => !frame.includes(first) && !frame.includes(second)));
  assert.ok(view.calls.has("organizations"));
  checkPhoneCommands(view.calls);
});

test("read-only phone opens one global Today and streams the desktop reply", async (t) => {
  const view = await paired(t, true, false);
  await view.click("메뉴 열기");
  await view.button("오늘 대화");
  assert.equal(view.doc.body.textContent.match(/오늘 대화/g)?.length, 1);
  assert.match(view.doc.body.textContent, /알 수 없는 조직/);
  assert.ok(view.frames.every((frame) => !frame.includes(first) && !frame.includes(second)));
  await view.click("오늘 대화");
  await view.find(() => view.doc.body.textContent.includes("Live answer"), "live reply");
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "desktop history");
  assert.ok(view.doc.querySelector("textarea").disabled);
  assert.ok(view.calls.has("reply_snapshot"));
  assert.ok(view.doc.querySelector(".remote-messages .approval-card button").disabled);
  checkPhoneCommands(view.calls);
});

test("phone sends consecutive messages to the same desktop Today using numeric message receipts", async (t) => {
  const view = await paired(t, true, true);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "desktop conversation");
  await view.click("이번만 허용");
  await view.find(() => !view.doc.body.textContent.includes("Approve?"), "desktop approval");
  assert.ok(view.calls.has("answer_work"));
  const w = view.doc.defaultView;
  const set = Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value")?.set;
  for (const prompt of ["First message", "Another message"]) {
    const input = view.doc.querySelector(".remote-compose-dock textarea");
    set?.call(input, prompt);
    input.dispatchEvent(new w.Event("input", { bubbles: true }));
    await view.click("전송");
    await view.find(() => view.sent.some((s) => s.prompt === prompt), "phone submission");
    await view.find(() => view.doc.body.textContent.includes(prompt), "sent message");
  }
  assert.deepEqual(
    view.sent.map((s) => [s.projectId, s.sessionId, s.permissionMode]),
    [
      ["today", "desktop", "guarded"],
      ["today", "desktop", "guarded"],
    ],
  );
  checkPhoneCommands(view.calls);
});

test("deployment picker renders the shared name and refreshes without displaying its ID", async (t) => {
  const view = await paired(t, true, false);
  await view.click("메뉴 열기");
  await view.click("배포");
  const picker = await view.find(
    () => view.doc.querySelector(".remote-deployments [role=combobox]"),
    "deployment organization",
  );
  assert.match(picker.textContent, /First Team/);
  view.rename();
  await view.find(
    () => picker.textContent.includes("Renamed Team"),
    "deployment organization rename",
  );
  assert.ok(view.frames.every((frame) => !frame.includes(first) && !frame.includes(second)));
  checkPhoneCommands(view.calls);
});

test("mobile deployment and project controls call registered phone commands", () => {
  const commands = new Set<string>();
  const screens = [
    "components/remote-app.tsx",
    "components/remote-code.tsx",
    "components/deployment-dashboard.tsx",
    "components/cloud-build-approvals.tsx",
    "components/cloud-releases.tsx",
    "components/github-actions.tsx",
    "components/chat-blocks/git.tsx",
    "components/chat-blocks/routine.tsx",
    "components/capture-panel.tsx",
    "components/capture-reminders.tsx",
    "components/project-context-panel.tsx",
    "lib/code-view.ts",
    "lib/project-memories.ts",
    "lib/session-git.ts",
    "lib/records.ts",
  ];
  for (const file of screens) {
    const raw = readFileSync(resolve(src, file), "utf8");
    const { code } = transformSync(raw, { loader: file.endsWith(".tsx") ? "tsx" : "ts" });
    const helpers: Record<string, string> = {
      "lib/session-git.ts": "gitOp",
      "lib/records.ts": "mutateRecord",
    };
    const helper = helpers[file];
    const source = helper ? code.slice(code.indexOf(`function ${helper}(`)) : code;
    for (const match of source.matchAll(
      /\b(?:call|poll)\(\s*(?:[\w.]+\s*\?\s*"([a-z_]+)"\s*:\s*)?"([a-z_]+)"/gu,
    )) {
      if (match[1]) commands.add(match[1]);
      commands.add(match[2]);
    }
  }
  for (const name of [
    "cloud_build_prepare",
    "cloud_build_commit",
    "cloud_release_prepare",
    "cloud_release_commit",
    "github_actions_prepare",
    "github_actions_commit",
    "chat_routine",
    "chat_routine_toggle",
    "save_routine",
    "git_op",
    "code_view",
    "project_diff",
    "mutate_app_record",
    "save_project_memory",
    "delete_project_memory",
  ])
    assert.ok(commands.has(name), name);
  checkPhoneCommands(commands);
});

test("phone Git reviews the preview before submitting its confirmation token", async (t) => {
  const view = await paired(t, false, true);
  const w = view.doc.defaultView;
  const requests: Record<string, unknown>[] = [];
  let approve = false;
  const fetch = w.fetch;
  w.fetch = async (url: string, init: RequestInit) => {
    const { command, args } = JSON.parse(String(init.body));
    if (command !== "git_op") return fetch(url, init);
    requests.push(args);
    const result = args.token
      ? { result: "done" }
      : { token: "reviewed", subject: { branch: "topic" } };
    return { ok: true, json: async () => ({ result }) };
  };
  w.confirm = (text: string) => {
    assert.match(text, /topic/);
    return approve;
  };
  await assert.rejects(w.gitOp("session", "reset"), /취소/);
  assert.equal(requests.length, 1);
  approve = true;
  assert.equal((await w.gitOp("session", "reset")).result, "done");
  assert.equal(requests.length, 3);
  assert.equal(requests[2].token, "reviewed");
});

test("an open phone switches to the language the Mac reports", async (t) => {
  const view = await paired(t, false, true);
  const w = view.doc.defaultView;
  const mac = w.fetch;
  let chosen = "ko";
  let pack: { code: string; digest: string } | undefined;
  let downloads = 0;
  w.fetch = async (url: string, init: RequestInit) => {
    if (url === "/api/command" && JSON.parse(String(init.body)).kind === "screenPack") {
      downloads++;
      return {
        ok: true,
        json: async () => ({ ...pack, entries: { "Remote task request": "依頼" } }),
      };
    }
    const reply = await mac(url, init);
    if (url !== "/api/command") return reply;
    const identity = await reply.json();
    return { ...reply, json: async () => ({ ...identity, language: chosen, pack }) };
  };
  const composer = (label: string) => view.doc.querySelector(`textarea[aria-label="${label}"]`);
  await view.find(() => composer("원격 작업 요청"), "Korean composer");
  chosen = "en";
  w.dispatchEvent(new w.Event("online"));
  await view.find(() => composer("Remote task request"), "English composer");
  pack = { code: "ja", digest: "first" };
  w.dispatchEvent(new w.Event("online"));
  await view.find(() => composer("依頼"), "Japanese composer");
  assert.equal(downloads, 1);
  pack = undefined;
  chosen = "ko";
  w.dispatchEvent(new w.Event("online"));
  await view.find(() => composer("원격 작업 요청"), "Korean composer again");
});

test("phone memory editor is available only to writable devices", async (t) => {
  for (const writable of [true, false]) {
    const view = await paired(t, false, writable);
    await view.click("메뉴 열기");
    await view.click("메모리");
    await view.find(() => view.calls.has("project_memories"), "memories");
    assert.equal(view.doc.body.textContent.includes("메모리 추가"), writable);
    if (writable) {
      await view.click("메모리 추가");
      for (const [label, value] of [
        ["메모리 제목", "Example"],
        ["메모리 내용", "Draft"],
      ]) {
        const input = view.doc.querySelector(`[aria-label="${label}"]`);
        assert.ok(input);
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(
          input,
          value,
        );
        input.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
      }
      await view.click("저장");
      await view.find(() => view.calls.has("save_project_memory"), "save memory");
      await view.click("삭제");
      assert.ok(!view.calls.has("delete_project_memory"));
      await view.click("삭제 확인");
      await view.find(() => view.calls.has("delete_project_memory"), "delete memory");
    }
    checkPhoneCommands(view.calls);
  }
});

test("the phone deployment menu offers cloud releases without a previous chat and keeps Compose on Mac", async (t) => {
  const view = await paired(t, false, true);
  await view.click("메뉴 열기");
  await view.click("배포");
  await view.find(() => view.calls.has("deployment_dashboard"), "deployment request");
  await view.find(() => view.doc.querySelector(".release-controls"), "release controls");
  assert.match(view.doc.body.textContent, /Release account/);
  assert.match(view.doc.body.textContent, /Mac에서/);
  checkPhoneCommands(view.calls);
});

test("the phone opens a project's code from Today, which has no folder of its own", async (t) => {
  const view = await paired(t, true, true);
  await view.click("메뉴 열기");
  await view.click("코드 보기");
  await view.find(() => view.doc.querySelector('[aria-label="코드를 볼 곳"]'), "place picker");
  await view.click("notes.txt");
  await view.find(() => view.doc.body.textContent.includes("Phone example"), "file text");
  checkPhoneCommands(view.calls);
});

test("the phone shows an HTML file as a live page framed from its own address", async (t) => {
  const view = await paired(t, false, false);
  await view.click("메뉴 열기");
  await view.click("코드 보기");
  await view.click("page.html");
  const tab = await view.find(
    () => [...view.doc.querySelectorAll('[role="tab"]')].find((el) => el.textContent === "화면"),
    "page tab",
  );
  tab.dispatchEvent(new view.doc.defaultView.MouseEvent("mousedown", { bubbles: true, button: 0 }));
  const frame = await view.find(
    () => view.doc.querySelector('iframe[src="/api/page/tok/page.html"]'),
    "page frame",
  );
  assert.equal(
    frame.getAttribute("sandbox"),
    "allow-scripts allow-forms allow-modals",
    "the page shares the phone app's address, so it gets no origin and cannot move the app",
  );
  checkPhoneCommands(view.calls);
});

test("the phone draws a Markdown file and opens the file it links to", async (t) => {
  const view = await paired(t, false, false);
  await view.click("메뉴 열기");
  await view.click("코드 보기");
  await view.click("docs/guide.md");
  const tab = await view.find(
    () => [...view.doc.querySelectorAll('[role="tab"]')].find((el) => el.textContent === "화면"),
    "page tab",
  );
  tab.dispatchEvent(new view.doc.defaultView.MouseEvent("mousedown", { bubbles: true, button: 0 }));
  await view.find(
    () => view.doc.querySelector("article h1")?.textContent === "Phone guide",
    "drawn document",
  );
  await view.click("notes");
  await view.find(() => view.doc.body.textContent.includes("Phone example"), "linked file");
  checkPhoneCommands(view.calls);
});

test("read-only phone opens changes, a file and the project diff without writing", async (t) => {
  const view = await paired(t, false, false);
  await view.click("메뉴 열기");
  await view.click("코드 보기");
  await view.click("notes.txt");
  await view.find(() => view.doc.body.textContent.includes("Phone example"), "file text");
  await view.click("프로젝트 변경점");
  await view.find(() => view.doc.body.textContent.includes("+ Example diff"), "project diff");
  assert.ok(!view.calls.has("git_op"));
  checkPhoneCommands(view.calls);
});

test("Cloud Build on a phone sends a ticket only after explicit confirmation", async (t) => {
  for (const writable of [false, true]) {
    const view = mountDesktop(
      (await bundle).outputFiles[0].text,
      {},
      { path: "/remote", visible: true, configureWindow: freezeClock },
    );
    t.after(() => view.close());
    const w = view.doc.defaultView;
    const calls = new Set<string>();
    const writes: Record<string, unknown>[] = [];
    const account = { id: "cloud", identity: "mock", label: "Sample" };
    const build = {
      id: "build",
      project: "sample",
      region: "global",
      repository: "Repo",
      branch: "topic",
      commit: "1234",
    };
    w.fetch = async (url: string, init: RequestInit) => {
      assert.equal(url, "/api/rpc");
      const { command, args } = JSON.parse(String(init.body));
      calls.add(command);
      const result = (value: unknown) => ({ ok: true, json: async () => ({ result: value }) });
      if (command === "cloud_build_list")
        return result({
          account,
          org: "work",
          project: "sample",
          region: "global",
          rows: [build],
          checkedAt: "2026-01-01",
          canApprove: true,
        });
      if (command === "cloud_build_regions") return result({ options: [] });
      writes.push(args);
      if (command === "cloud_build_prepare")
        return result({
          org: "work",
          ticket: "one-use",
          expiresAt: NOW + 60000,
          account,
          build,
          decision: "APPROVED",
        });
      return result({
        confirmed: true,
        decision: "APPROVED",
        build,
        message: "done",
        auditSaved: true,
      });
    };
    w.approvals("work", writable);
    const approve = await view.find(
      () => [...view.doc.querySelectorAll("button")].find((el) => el.textContent.trim() === "승인"),
      "review approval",
    );
    assert.equal(approve.disabled, !writable);
    if (writable) {
      await view.click("승인");
      await view.button("승인하고 빌드 시작");
      assert.ok(view.doc.body.textContent.includes("Work · Sample"));
      assert.deepEqual(writes, [
        {
          org: "work",
          accountId: "cloud",
          project: "sample",
          region: "global",
          buildId: "build",
          decision: "APPROVED",
        },
      ]);
      await view.click("승인하고 빌드 시작");
      await view.find(() => writes.length === 2, "commit ticket");
      assert.deepEqual(writes[1], { org: "work", accountId: "cloud", ticket: "one-use" });
    } else assert.deepEqual(writes, []);
    checkPhoneCommands(calls);
  }
});

test("phone shares the composer submission contract with modified Enter", async (t) => {
  const view = await paired(t, true, true);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "paired");
  await view.click("이번만 허용");
  await view.find(() => !view.doc.body.textContent.includes("Approve?"), "approval");
  const box = view.doc.querySelector(".remote-compose-dock textarea");
  await composerScenario(view, box, () => view.sent.map((entry) => entry.prompt), true);
});

test("read-only phone shows the warning badge, progress and full panel without actions", async (t) => {
  const view = await paired(t, false, false, true, true);
  const trigger = await view.find(
    () => view.doc.querySelector('button[aria-label="제작, 확인 필요 1"]'),
    "production",
  );
  assert.equal(trigger.querySelector(".count-badge").dataset.tone, "warning");
  trigger.click();
  await view.find(
    () => view.doc.querySelector(".production-drawer")?.textContent.includes("Harbor"),
    "items",
  );
  assert.ok(!view.doc.body.textContent.includes("결과 다시 확인"));
  await view.click("전체 보기");
  await view.find(
    () => view.doc.querySelector(".generation-panel")?.textContent.includes("Harbor"),
    "phone panel",
  );
  assert.ok(!view.doc.querySelector(".generation-progress article > div button"));
  checkPhoneCommands(view.calls);
});

test("Today on a phone uses both drawers and respects read-only devices", async (t) => {
  for (const writable of [false, true]) {
    const view = await paired(t, true, writable, false, false, false, true);
    await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
    const bar = view.doc.querySelector(".remote-compose-dock .today-briefing-bar");
    assert.ok(bar);
    await view.find(() => bar.textContent === "알림1할 일1", "phone counts");
    await view.click("메뉴 열기");
    const badge = await view.find(
      () => view.doc.querySelector(".remote-drawer .important-notice-badge"),
      "phone Today badge",
    );
    assert.equal(badge.textContent, "1");
    badge.closest("button").click();
    await view.find(
      () =>
        !view.doc.querySelector(".remote-drawer") &&
        view.doc.activeElement?.getAttribute("aria-label") === "메뉴 열기",
      "closed menu and restored focus",
    );
    assert.ok(!view.doc.querySelector(".composer-drawer"));
    await view.click("알림 열기");
    const notices = await view.find(
      () => view.doc.querySelector('.composer-drawer[aria-label="알림"]'),
      "notices",
    );
    assert.match(notices.textContent, /Phone notice/);
    assert.equal(!!notices.querySelector('[aria-label="읽음으로 표시"]'), writable);
    assert.equal(notices.textContent.includes("모두 읽음"), writable);
    await view.click("할 일 열기");
    const tasks = await view.find(
      () => view.doc.querySelector('.composer-drawer[aria-label="할 일"]'),
      "tasks",
    );
    assert.match(tasks.textContent, /Phone reminder/);
    assert.equal(!!tasks.querySelector('[aria-label="Phone reminder 완료"]'), writable);
  }
});

test("phone keeps browser history and does not handle the desktop navigation shortcuts", async (t) => {
  const view = await paired(t, true, false);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "phone conversation");
  const w = view.doc.defaultView;
  assert.ok(!view.doc.querySelector(".app-history"));
  for (const key of ["[", "]"]) {
    const event = new w.KeyboardEvent("keydown", {
      key,
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    assert.equal(view.doc.body.dispatchEvent(event), true);
  }
  const before = w.location.href;
  w.history.pushState(null, "", "#sample");
  w.history.back();
  await view.find(() => w.location.href === before, "browser back");
  assert.ok(view.doc.body.textContent.includes("From desktop"));
});

test("a failed phone send keeps the composer unlocked and offers restore and dismiss on network failure", async (t) => {
  const view = await paired(t, true, true);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "desktop conversation");
  await view.click("이번만 허용");
  await view.find(() => !view.doc.body.textContent.includes("Approve?"), "approval cleared");
  const w = view.doc.defaultView;
  const set = Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value")?.set;
  const typeText = (text: string) => {
    const input = view.doc.querySelector(".remote-compose-dock textarea");
    set?.call(input, text);
    input.dispatchEvent(new w.Event("input", { bubbles: true }));
    return input;
  };
  const baseFetch = w.fetch;
  let failOnce = true;
  w.fetch = async (url: string, init: RequestInit) => {
    if (url === "/api/rpc") {
      const { command } = JSON.parse(String(init.body));
      if (command === "start_work" && failOnce) {
        failOnce = false;
        throw new w.TypeError("Failed to fetch");
      }
    }
    return baseFetch(url, init);
  };
  typeText("First attempt");
  await view.click("전송");
  await view.find(
    () => view.doc.body.textContent.includes("Mac의 전송 확인을 받지 못했어요."),
    "failed send message",
  );
  assert.ok(view.doc.querySelector(".remote-outgoing"));
  for (const label of ["다시 보내기", "입력창으로", "전송 취소"]) {
    const button = [...view.doc.querySelectorAll(".remote-outgoing button")].find(
      (el) => el.textContent?.trim() === label,
    );
    assert.ok(button, label);
  }
  typeText("Second attempt");
  const sendButton = view.doc.querySelector('button[aria-label="전송"]');
  assert.ok(sendButton);
  assert.equal(sendButton.disabled, false);
  await view.click("전송");
  await view.find(() => view.sent.some((s) => s.prompt === "Second attempt"), "second send");
  await view.find(() => view.doc.body.textContent.includes("Second attempt"), "second message");
  await view.click("입력창으로");
  await view.find(
    () => view.doc.querySelector(".remote-compose-dock textarea")?.value === "First attempt",
    "restored failed draft",
  );
  typeText("");
  failOnce = true;
  typeText("Third attempt");
  await view.click("전송");
  await view.find(() => view.doc.body.textContent.includes("Third attempt"), "third failed bubble");
  await view.find(
    () => view.doc.body.textContent.includes("Mac의 전송 확인을 받지 못했어요."),
    "third failed error",
  );
  await view.click("전송 취소");
  await view.find(() => !view.doc.querySelector(".remote-outgoing"), "dismissed failed bubble");
});

test("an archived conversation on a writable phone explains the state and restores before sending", async (t) => {
  const view = await paired(t, true, true, true);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "paired");
  const w = view.doc.defaultView;
  const baseFetch = w.fetch;
  let sourceArchived = true;
  let archivedSyncs = 0;
  const managed: unknown[] = [];
  w.fetch = async (url: string, init: RequestInit) => {
    if (url === "/api/rpc") {
      const { command, args } = JSON.parse(String(init.body));
      if (command === "manage_session") {
        managed.push(args);
        if (args.sessionId === "source" && typeof args.archived === "boolean") {
          sourceArchived = args.archived;
        }
        return { ok: true, json: async () => ({ result: {} }) };
      }
      if (command === "workspace_sync") {
        const res = await baseFetch(url, init);
        const payload = await res.json();
        const sessions = payload.result.sessions.map((s: { id: string; archived: boolean }) =>
          s.id === "source" ? { ...s, archived: sourceArchived } : s,
        );
        if (sourceArchived) archivedSyncs++;
        return { ok: true, json: async () => ({ result: { ...payload.result, sessions } }) };
      }
    }
    return baseFetch(url, init);
  };
  w.dispatchEvent(new w.Event("online"));
  await view.find(() => archivedSyncs > 0, "a sync that reports the archived conversation");
  w.openCaptureSource({ sessionId: "source", messageId: "1" });
  const input = await view.find(() => {
    const box = view.doc.querySelector(".remote-compose-dock textarea");
    return box?.getAttribute("placeholder")?.includes("보관된 대화예요") ? box : null;
  }, "archived placeholder");
  const set = Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value")?.set;
  set?.call(input, "After restore");
  input.dispatchEvent(new w.Event("input", { bubbles: true }));
  const sendButton = view.doc.querySelector('button[aria-label="전송"]');
  assert.equal(sendButton?.disabled, true);
  await view.click("대화 복원");
  await view.find(() => managed.length === 1, "manage_session called");
  assert.deepEqual(managed[0], { sessionId: "source", archived: false });
  await view.find(
    () => view.doc.querySelector('button[aria-label="전송"]')?.disabled === false,
    "send unlocked after restore",
  );
  await view.click("전송");
  await view.find(() => view.sent.some((s) => s.prompt === "After restore"), "sent after restore");
});

type PhoneView = Awaited<ReturnType<typeof paired>>;
const phoneBox = (view: PhoneView) => view.doc.querySelector(".remote-compose-dock textarea");
function typeOnPhone(view: PhoneView, text: string) {
  const w = view.doc.defaultView;
  const box = phoneBox(view);
  Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value")?.set?.call(box, text);
  box.dispatchEvent(new w.Event("input", { bubbles: true }));
}
function desktopSession(view: PhoneView, initial: Record<string, unknown>) {
  const w = view.doc.defaultView;
  const fetch = w.fetch;
  const stops: unknown[] = [];
  let state = initial;
  const patch = (row: { id: string }) => (row.id === "desktop" ? { ...row, ...state } : row);
  w.fetch = async (url: string, init: RequestInit) => {
    const { command, args } = url === "/api/rpc" ? JSON.parse(String(init.body)) : {};
    if (command === "stop_work") {
      stops.push(args);
      return { ok: true, json: async () => ({ result: {} }) };
    }
    if (command === "reply_snapshot") return { ok: true, json: async () => ({ result: null }) };
    const response = await fetch(url, init);
    if (command !== "workspace_sync") return response;
    const { result } = await response.json();
    const sessions = result.sessions.map(patch);
    const details = result.details.map((row: { metadata: { id: string } }) => ({
      ...row,
      metadata: patch(row.metadata),
    }));
    return { ok: true, json: async () => ({ result: { ...result, sessions, details } }) };
  };
  const sync = (next: Record<string, unknown>) => {
    state = next;
    w.dispatchEvent(new w.Event("online"));
  };
  sync(initial);
  return { stops, sync };
}

test("Escape on a phone stops the run once, says it is stopping and hands the unanswered request back", async (t) => {
  const view = await paired(t, true, true);
  const w = view.doc.defaultView;
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "phone conversation");
  const desktop = desktopSession(view, { status: "running", approvals: [] });
  await view.button("작업 중단");
  const pressEscape = () =>
    phoneBox(view).dispatchEvent(
      new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  const progress = () => view.doc.querySelector(".remote-messages .chat-progress")?.textContent;
  assert.equal(progress(), "생각하는 중…");
  assert.equal(pressEscape(), false);
  await view.find(() => progress() === "중단하는 중…", "the stop shown before the run ends");
  assert.equal(phoneBox(view).value, "From desktop");
  await view.button("다음 차례에 보내기");
  typeOnPhone(view, "");
  const stop = await view.find(
    () => view.doc.querySelector('button[aria-label="작업 중단"]'),
    "stop button",
  );
  assert.ok(stop.disabled, "a stop already asked for cannot be asked for again");
  pressEscape();
  assert.deepEqual(desktop.stops, [{ sessionId: "desktop" }]);
  desktop.sync({ status: "stopped", approvals: [] });
  await view.find(() => !view.doc.querySelector('button[aria-label="작업 중단"]'), "stopped run");
  assert.equal(progress(), undefined);
  checkPhoneCommands(new Set([...view.calls, "stop_work"]));
});

test("a phone shows one compaction notice, inside the conversation", async (t) => {
  const view = await paired(t, true, true);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "phone conversation");
  desktopSession(view, {
    status: "running",
    activities: [{ text: "", detail: "t2e:compaction:start" }],
  });
  const notices = () => [...view.doc.querySelectorAll(".compaction-notice")];
  await view.find(() => notices().length > 0, "compaction notice");
  assert.equal(notices().length, 1);
  assert.ok(notices()[0].closest(".remote-messages"));
});

test("a slash on a phone lists commands without keyboard hints, and a tap runs one", async (t) => {
  const view = await paired(t, true, true);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "phone conversation");
  typeOnPhone(view, "/ren");
  const menu = await view.find(
    () => view.doc.querySelector('[role="listbox"][aria-label="대화 명령"]'),
    "phone command list",
  );
  const options = [...menu.querySelectorAll('[role="option"]')];
  assert.deepEqual(
    options.map((option) => option.querySelector("strong")?.textContent),
    ["/rename"],
  );
  assert.ok(menu.closest("[data-touch]"), "rows are tall enough for a finger");
  assert.doesNotMatch(view.doc.body.textContent, /Enter 선택/u);
  options[0].click();
  await view.find(() => phoneBox(view).value === "/rename Daily", "the title ready to edit");
});

test("a phone reader who scrolls up gets a button back to the latest message", async (t) => {
  const view = await paired(t, true, true);
  const w = view.doc.defaultView;
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "phone conversation");
  const scroller = view.doc.querySelector(".remote-messages");
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 5000 });
  const latest = () => view.doc.querySelector('button[aria-label="최신 메시지로 이동"]');
  assert.ok(!latest());
  scroller.scrollTop = 0;
  scroller.dispatchEvent(new w.Event("scroll"));
  const button = await view.find(latest, "latest message button");
  assert.ok(!button.closest(".remote-messages"), "the button does not scroll away");
  button.click();
  await view.find(() => !latest(), "the button leaves");
  assert.equal(scroller.scrollTop, 5000);
});
test("a wrong or expired code on the phone says so in the display language", async (t) => {
  for (const [language, message, name, code, connect] of [
    [
      "en",
      "That code is wrong or has expired. Make a new code on your Mac.",
      "Device name",
      "8-digit pairing code",
      "Connect",
    ],
    [
      "ko",
      "코드가 틀렸거나 만료됐어요. Mac에서 새 코드를 만들어 주세요.",
      "기기 이름",
      "8자리 연결 코드",
      "연결",
    ],
  ]) {
    const view = mountDesktop(
      (await bundle).outputFiles[0].text,
      {},
      { path: "/remote", visible: true, configureWindow: freezeClock },
    );
    t.after(() => view.close());
    view.doc.documentElement.lang = language;
    const w = view.doc.defaultView;
    const refused = (error: string) => ({ ok: false, status: 401, json: async () => ({ error }) });
    w.fetch = async (url: string) =>
      refused(url === "/api/pair" ? "Invalid or expired pairing code" : "Pair this device");
    w.phone();
    await view.field(name, "Synthetic phone");
    await view.field(code, "12345678");
    (await view.button(connect)).click();
    const alert = await view.find(() => view.doc.querySelector('[role="alert"]'), "refused code");
    assert.equal(alert.textContent, message);
  }
});

for (const language of ["en", "ko"]) {
  for (const [variant, prompt] of [
    ["English", "Show me what you're making now"],
    ["English typed with a phone keyboard apostrophe", "Show me what you\u2019re making now"],
    ["Korean", "지금 만드는 거 보여 줘"],
    ["compact Korean", "지금만드는거보여줘?"],
  ] as const) {
    test(`phone opens creation status for ${variant} input in ${language}`, async (t) => {
      const view = await paired(t, true, true, false, true);
      const w = view.doc.defaultView;
      const mac = w.fetch;
      w.fetch = async (url: string, init: RequestInit) => {
        const reply = await mac(url, init);
        if (url !== "/api/command") return reply;
        const identity = await reply.json();
        return { ...reply, json: async () => ({ ...identity, language }) };
      };
      const label = language === "ko" ? "원격 작업 요청" : "Remote task request";
      const input = await view.find(
        () => view.doc.querySelector(`textarea[aria-label="${label}"]`),
        "composer",
      );
      Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value")?.set?.call(
        input,
        prompt,
      );
      input.dispatchEvent(new w.Event("input", { bubbles: true }));
      await view.click(language === "ko" ? "전송" : "Send");
      await view.find(
        () => view.doc.querySelector(".generation-panel") || view.sent.length,
        "submission",
      );
      assert.equal(view.sent.length, 0);
      assert.ok(view.doc.querySelector(".generation-panel"));
    });
  }
}

test("phone sends a near miss as an ordinary message", async (t) => {
  const view = await paired(t, true, true, false, true);
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  const w = view.doc.defaultView;
  const input = view.doc.querySelector(".remote-compose-dock textarea");
  const prompt = "Show me what you're making now please";
  Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value")?.set?.call(
    input,
    prompt,
  );
  input.dispatchEvent(new w.Event("input", { bubbles: true }));
  await view.click("전송");
  await view.find(() => view.sent.length, "normal message");
  assert.equal(view.sent[0].prompt, prompt);
});

test("phone errors use the reported language and default to the display language", async (t) => {
  const view = await paired(t, true, true);
  const w = view.doc.defaultView;
  await view.find(() => view.doc.body.textContent.includes("From desktop"), "today");
  for (const [error, language, visible, pack] of [
    ["요청을 처리하지 못했어요.", "en", false],
    ["요청을 처리하지 못했어요.", "ko", true],
    ["Choose a pending suggestion.", "en", true],
    ["Choose a pending suggestion.", undefined, false],
    ["失敗しました。", "en", true, { code: "ja" }],
  ] as const) {
    w.fetch = async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error, language, pack }),
    });
    await assert.rejects(w.remoteCall("workspace_sync"), (cause) => {
      assert.equal(w.phoneError(cause, "Failed.") === error, visible);
      return true;
    });
  }
});

test("phone restores screen translations and fetches only changed content", async (t) => {
  const view = await setup(t);
  const w = view.doc.defaultView;
  let calls = 0;
  const info = { code: "ja", digest: "a" };
  const fetchPack = async () => {
    calls++;
    return { ...info, entries: { Settings: "設定" } };
  };
  const sync = async (language, pack?) => {
    const loaded = await w.packs.loadPhonePack(pack, fetchPack);
    w.packs.applyPhoneLanguage(language, loaded);
  };
  await sync("en");
  assert.equal(calls, 0);
  await sync("en", info);
  assert.equal(w.currentText()("Settings", ""), "設定");
  assert.equal(w.currentText()("Missing", ""), "Missing");
  await sync("en", info);
  assert.equal(calls, 1);
  await sync("en");
  assert.equal(w.currentText()("Settings", ""), "Settings");
  view.doc.documentElement.dataset.packDigest = "a";
  view.doc.documentElement.lang = "ja";
  w.packs.restorePhonePack();
  assert.equal(w.currentText()("Settings", ""), "設定");
  info.digest = "b";
  await sync("en", info);
  assert.equal(calls, 2);
  await sync("ko");
  assert.equal(w.currentText()("Settings", "설정"), "설정");
});
